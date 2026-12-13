import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { logger } from './logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXE_PATH = path.join(__dirname, 'WinCred.exe');
const PS1_PATH = path.join(__dirname, 'wincred.ps1');

const TARGET_NAME = 'LegacyGeneric:target=gemini:antigravity';

function runWinCred(action, args = [], stdinInput = undefined) {
  if (fs.existsSync(EXE_PATH)) {
    try {
      return execFileSync(EXE_PATH, [action, TARGET_NAME, ...args], {
        encoding: 'utf8',
        timeout: 15000,
        windowsHide: true,
        input: stdinInput
      }).trim();
    } catch (exeErr) {
      logger.warn('cred-manager', `WinCred.exe ${action} failed, falling back to PowerShell: ${exeErr.message}`);
    }
  }

  const psArgs = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-File', PS1_PATH,
    '-Action', action,
    '-Target', TARGET_NAME,
  ];
  if (action === 'write') {
    const userName = args[0] || 'antigravity';
    const b64 = stdinInput ?? args[1] ?? '';
    psArgs.push('-UserName', userName, '-Base64Payload', b64);
  }
  return execFileSync('powershell.exe', psArgs, {
    encoding: 'utf8',
    timeout: 25000,
    windowsHide: true
  }).trim();
}

/**
 * Reads the active Antigravity OAuth session from Windows Credential Manager.
 * @returns {object|null} Parsed credential object or null
 */
export function readActiveCredential() {
  try {
    const output = runWinCred('read');

    if (!output) return null;
    const jsonStr = Buffer.from(output, 'base64').toString('utf8');
    const parsed = JSON.parse(jsonStr);
    logger.debug('cred-manager', `Active credential read: ${parsed?.id_token_email || 'unknown'}`);
    return parsed;
  } catch (err) {
    logger.error('cred-manager', 'Error reading active credential', err);
    return null;
  }
}

/**
 * Writes an OAuth session into Windows Credential Manager for Antigravity.
 * @param {object|string} credentialObj - The session JSON object or string
 * @param {string} userName - The username/email associated with the credential
 * @returns {boolean} True if successfully written
 */
export function writeActiveCredential(credentialObj, userName = 'antigravity') {
  try {
    const rawJson = typeof credentialObj === 'string' ? credentialObj : JSON.stringify(credentialObj);
    const b64 = Buffer.from(rawJson, 'utf8').toString('base64');
    const output = runWinCred('write', [userName], b64);

    const ok = output.toLowerCase().includes('true');
    logger.info('cred-manager', `Wrote active credential for ${userName}: success=${ok}`);
    return ok;
  } catch (err) {
    logger.error('cred-manager', 'Error writing active credential', err);
    return false;
  }
}
