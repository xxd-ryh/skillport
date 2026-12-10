import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const SKILLPORT_DIR = process.env.SKILLPORT_HOME || path.join(os.homedir(), '.skillport');

export function configPath() {
  return path.join(SKILLPORT_DIR, 'config.json');
}

export function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  } catch {
    return { registryUrl: 'http://localhost:7410', token: null, sidecarUrl: 'http://localhost:7420' };
  }
}

export function saveConfig(patch) {
  fs.mkdirSync(SKILLPORT_DIR, { recursive: true });
  const cfg = { ...loadConfig(), ...patch };
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2) + '\n');
  return cfg;
}

export function keysDir() {
  return path.join(SKILLPORT_DIR, 'keys');
}

export function loadKey(keyPath) {
  const p = keyPath || path.join(keysDir(), 'default.json');
  if (!fs.existsSync(p)) {
    const err = new Error(`signing key not found at ${p}. Run "skillport keygen" first.`);
    err.code = 'KEY_MISSING';
    throw err;
  }
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}
