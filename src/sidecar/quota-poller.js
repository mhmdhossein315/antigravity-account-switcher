import { listProfiles, updateProfileQuota } from './vault-manager.js';
import { callLsRpc, isLsAvailable } from './ls-client.js';

/**
 * Calculates human-friendly countdown until resetTime.
 * Supports days, hours, and minutes.
 * @param {string|null} resetTimeIso 
 * @returns {{ text: string, isExpired: boolean, minutesLeft: number }}
 */
export function calculateResetCountdown(resetTimeIso) {
  if (!resetTimeIso) {
    return { text: 'Refreshed', isExpired: true, minutesLeft: 0 };
  }

  const resetDate = new Date(resetTimeIso);
  const now = new Date();
  const diffMs = resetDate.getTime() - now.getTime();

  if (diffMs <= 0) {
    return { text: 'Ready (Refilled)', isExpired: true, minutesLeft: 0 };
  }

  const totalMinutes = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;

  let text = '';
  if (days > 0) {
    text = `${days}d ${hours}h`;
  } else if (hours > 0) {
    text = `${hours}h ${mins}m`;
  } else {
    text = `${mins}m`;
  }

  return { text: `Resets in ${text}`, isExpired: false, minutesLeft: totalMinutes };
}

/**
 * Parses GetUserStatus and RetrieveUserQuotaSummary responses into a normalized quota object.
 */
function parseQuotaResponses(u, quotaData) {
  let fiveHourQuota = 1.0;
  let fiveHourResetTime = null;
  let fiveHourDesc = '';
  let weeklyQuota = 1.0;
  let weeklyResetTime = null;
  let weeklyDesc = '';

  const groups = quotaData?.response?.groups || quotaData?.groups || [];
  const geminiGroup = groups.find(g => g.displayName && g.displayName.includes('Gemini')) || groups[0];
  if (geminiGroup && geminiGroup.buckets) {
    const weeklyBucket = geminiGroup.buckets.find(b => b.window === 'weekly' || b.bucketId === 'gemini-weekly');
    const fiveHourBucket = geminiGroup.buckets.find(b => b.window === '5h' || b.bucketId === 'gemini-5h');

    if (weeklyBucket) {
      weeklyQuota = typeof weeklyBucket.remainingFraction === 'number' ? weeklyBucket.remainingFraction : 1.0;
      weeklyResetTime = weeklyBucket.resetTime || null;
      weeklyDesc = weeklyBucket.description || '';
    }
    if (fiveHourBucket) {
      fiveHourQuota = typeof fiveHourBucket.remainingFraction === 'number' ? fiveHourBucket.remainingFraction : 1.0;
      fiveHourResetTime = fiveHourBucket.resetTime || null;
      fiveHourDesc = fiveHourBucket.description || '';
    }
  }

  // Fallback to clientModelConfigs if RetrieveUserQuotaSummary didn't provide buckets
  if (fiveHourResetTime === null && weeklyResetTime === null) {
    const configs = u.cascadeModelConfigData?.clientModelConfigs || [];
    const flashModel = configs.find(c => c.modelId && c.modelId.includes('flash') && c.quotaInfo && typeof c.quotaInfo.remainingFraction === 'number')
                    || configs.find(c => c.quotaInfo && typeof c.quotaInfo.remainingFraction === 'number');
    const weeklyModel = configs.find(c => c.modelId && (c.modelId.includes('claude') || c.modelId.includes('thinking') || c.modelId.includes('sonnet')) && c.quotaInfo && typeof c.quotaInfo.remainingFraction === 'number');

    if (flashModel && flashModel.quotaInfo) {
      fiveHourQuota = flashModel.quotaInfo.remainingFraction;
      fiveHourResetTime = flashModel.quotaInfo.resetTime || null;
    }
    if (weeklyModel && weeklyModel.quotaInfo) {
      weeklyQuota = weeklyModel.quotaInfo.remainingFraction;
      weeklyResetTime = weeklyModel.quotaInfo.resetTime || null;
    }
  }

  const tier = u.planStatus?.planInfo?.teamsTier || '';
  let plan = u.planStatus?.planInfo?.planName || '';
  if (!plan) {
    if (tier.includes('PRO') || tier.includes('PLUS')) plan = 'Pro';
    else if (tier.includes('TEAMS')) plan = 'Teams';
    else if (tier.includes('ENTERPRISE')) plan = 'Enterprise';
    else plan = 'Free';
  }

  return {
    email: u.email || '',
    name: u.name || '',
    plan,
    profilePictureUrl: u.profilePictureUrl || '',
    fiveHourQuota,
    fiveHourResetTime,
    fiveHourDesc,
    weeklyQuota,
    weeklyResetTime,
    weeklyDesc
  };
}

/**
 * Queries GetUserStatus and RetrieveUserQuotaSummary directly via LanguageServerService RPC.
 */
async function fetchActiveQuotaDirect() {
  let statusData = {};
  try {
    statusData = await callLsRpc('GetUserStatus', {}, 4000);
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      return { error: 'Unauthorized or session revoked', needsRelogin: true };
    }
    return { error: err.message };
  }

  const u = statusData.userStatus || {};
  if (!u.email && statusData.error) {
    return { error: 'Failed to retrieve active session', needsRelogin: true };
  }

  let quotaData = null;
  try {
    quotaData = await callLsRpc('RetrieveUserQuotaSummary', {}, 4000);
  } catch (eQuota) {
    console.warn('[quota-poller] RetrieveUserQuotaSummary failed, falling back to clientModelConfigs:', eQuota.message);
  }

  return parseQuotaResponses(u, quotaData);
}

/**
 * Calls RetrieveUserQuotaSummary and GetUserStatus RPCs directly (or via CDP fallback)
 * to retrieve the live active quota (5-hour limit and weekly limit) and Google profile metadata.
 * @param {import('./cdp-bridge.js').CdpBridge} [cdp] 
 */
export async function fetchActiveQuota(cdp) {
  try {
    let result = null;
    if (isLsAvailable()) {
      result = await fetchActiveQuotaDirect();
    } else if (cdp && cdp.isConnected) {
      const expr = `(async () => {
        try {
          const csrf = window.__APP_CONFIG__?.csrfToken || '';
          const port = window.location.port || '51339';
          const headers = {
            'Content-Type': 'application/json',
            'x-codeium-csrf-token': csrf
          };

          const statusRes = await fetch('https://127.0.0.1:' + port + '/exa.language_server_pb.LanguageServerService/GetUserStatus', {
            method: 'POST',
            headers,
            body: JSON.stringify({})
          });

          if (statusRes.status === 401 || statusRes.status === 403) {
            return { error: 'Unauthorized or session revoked', needsRelogin: true };
          }

          const statusData = statusRes.ok ? await statusRes.json() : {};
          const u = statusData.userStatus || {};

          if (!statusRes.ok || (!u.email && statusData.error)) {
            return { error: 'Failed to retrieve active session', needsRelogin: true };
          }

          let quotaData = null;
          try {
            const quotaRes = await fetch('https://127.0.0.1:' + port + '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary', {
              method: 'POST',
              headers,
              body: JSON.stringify({})
            });
            if (quotaRes.ok) {
              quotaData = await quotaRes.json();
            }
          } catch {}

          return { u, quotaData };
        } catch (e) {
          return { error: e.message };
        }
      })()`;

      const raw = await cdp.evaluate(expr);
      result = raw?.u ? parseQuotaResponses(raw.u, raw.quotaData) : raw;
    } else {
      return null;
    }

    if (!result || result.error) {
      console.warn('[quota-poller] Live quota check returned error:', result?.error);
      if (result?.needsRelogin) {
        const profiles = listProfiles();
        const activeProfile = profiles.find(p => p.isActive);
        if (activeProfile) {
          updateProfileQuota(
            activeProfile.email,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            true // needsRelogin
          );
        }
      }
      return null;
    }

    // Update active profile in vault
    if (result.email) {
      updateProfileQuota(
        result.email,
        result.fiveHourQuota,
        result.fiveHourResetTime,
        result.plan,
        result.profilePictureUrl,
        result.name,
        result.weeklyQuota,
        result.weeklyResetTime,
        result.fiveHourDesc,
        result.weeklyDesc,
        false // session is active & valid
      );
    }

    return result;
  } catch (err) {
    console.error('[quota-poller] Failed to query live quota:', err.message);
    return null;
  }
}

/**
 * Returns formatted quota summary for all vaulted profiles with dual limits (5-Hour & Weekly).
 * @param {import('./cdp-bridge.js').CdpBridge} [cdp] 
 */
export async function getAllAccountsQuotaSummary(cdp) {
  if (isLsAvailable()) {
    await fetchActiveQuota(cdp);
  } else if (cdp) {
    if (!cdp.isConnected && !cdp.isConnecting) {
      try {
        await cdp.connect();
      } catch (e) {
        console.warn('[quota-poller] Reconnect attempt failed:', e.message);
      }
    }
    if (cdp.isConnected) {
      await fetchActiveQuota(cdp);
    }
  }

  const profiles = listProfiles();
  return profiles.map(p => {
    // 5-Hour Limit
    let fiveHourFraction = typeof p.fiveHourQuota === 'number' ? p.fiveHourQuota : (typeof p.lastQuota === 'number' ? p.lastQuota : 1.0);
    const fiveHourReset = p.fiveHourResetTime || p.resetTime;
    const fiveHourCountdown = calculateResetCountdown(fiveHourReset);
    if (fiveHourCountdown.isExpired && fiveHourReset && fiveHourFraction < 1.0) {
      fiveHourFraction = 1.0;
    }
    const fiveHourPercent = Math.round(fiveHourFraction * 100);

    // Weekly Limit
    let weeklyFraction = typeof p.weeklyQuota === 'number' ? p.weeklyQuota : 1.0;
    const weeklyCountdown = calculateResetCountdown(p.weeklyResetTime);
    if (weeklyCountdown.isExpired && p.weeklyResetTime && weeklyFraction < 1.0) {
      weeklyFraction = 1.0;
    }
    const weeklyPercent = Math.round(weeklyFraction * 100);

    let status = 'ready';
    if (p.needsRelogin) {
      status = 'needs_relogin';
    } else if (p.isActive) {
      status = 'active';
    } else if (
      fiveHourPercent === 0 || 
      (!fiveHourCountdown.isExpired && fiveHourPercent < 10) ||
      weeklyPercent === 0 || 
      (!weeklyCountdown.isExpired && weeklyPercent < 10)
    ) {
      status = 'cooldown';
    }

    return {
      id: p.id,
      label: p.label,
      email: p.email,
      name: p.name || '',
      profilePictureUrl: p.profilePictureUrl || '',
      plan: p.plan || 'Free',
      isActive: !!p.isActive,
      // 5-Hour Limit properties
      fiveHourFraction,
      fiveHourPercent,
      fiveHourCountdownText: fiveHourCountdown.text,
      fiveHourDesc: p.fiveHourDesc || '',
      // Weekly Limit properties
      weeklyFraction,
      weeklyPercent,
      weeklyCountdownText: weeklyCountdown.text,
      weeklyDesc: p.weeklyDesc || '',
      // Legacy backward-compatibility mappings
      remainingFraction: fiveHourFraction,
      remainingPercent: fiveHourPercent,
      resetCountdownText: fiveHourCountdown.text,
      status: status
    };
  });
}
