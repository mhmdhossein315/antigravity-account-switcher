import { logger } from './logger.js';

/**
 * Checks whether the native Antigravity Language Server environment variables are present.
 * @returns {boolean}
 */
export function isLsAvailable() {
  return Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN);
}

/**
 * Calls a Connect-RPC method on the local Antigravity LanguageServerService.
 * @param {string} method - RPC method name (e.g. 'GetUserStatus', 'RetrieveUserQuotaSummary', 'Restart', 'AuthLogout')
 * @param {object} [body={}] - JSON request payload
 * @param {number} [timeoutMs=4000] - Request timeout in milliseconds
 * @returns {Promise<any>} Parsed JSON response
 */
export async function callLsRpc(method, body = {}, timeoutMs = 4000) {
  const address = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN;

  if (!address || !csrfToken) {
    throw new Error('ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN is not set');
  }

  const url = `http://${address}/exa.language_server_pb.LanguageServerService/${method}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-codeium-csrf-token': csrfToken,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const text = await res.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }

  if (!res.ok) {
    const err = new Error(data?.message || data?.error || `LanguageServerService/${method} failed with HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    logger.warn('ls-client', `RPC ${method} returned HTTP ${res.status}: ${err.message}`);
    throw err;
  }

  return data;
}
