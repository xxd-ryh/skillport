import fs from 'node:fs';
import path from 'node:path';
import { SkillportError, CODES } from './errors.js';

export const LOCKFILE_VERSION = 1;
export const LOCKFILE_NAME = 'skill.lock.json';

/**
 * Build a deterministic lockfile from a resolution result.
 * NOTE: no timestamps — same inputs must produce byte-identical output.
 *
 * @param {Map<string, {version, manifest}>} resolved
 * @param {Record<string, string>} integrityMap - key `${name}@${version}` -> sha256 of .skill bytes
 * @param {object} [root] - root manifest info (name/version)
 */
export function buildLockfile(resolved, integrityMap = {}, root = null) {
  const packages = {};
  const sorted = [...resolved.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const [name, { version, manifest }] of sorted) {
    const key = `${name}@${version}`;
    packages[key] = {
      integrity: integrityMap[key] || null,
      dependencies: sortedObject(manifest.dependencies || {}),
      risk: manifest.risk?.selfAssessed || 'medium',
    };
  }
  const lock = {
    lockfileVersion: LOCKFILE_VERSION,
    packages: sortedObject(packages),
  };
  if (root) lock.root = { name: root.name, version: root.version };
  return lock;
}

function sortedObject(obj) {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
}

export function readLockfile(dir) {
  const p = path.join(dir, LOCKFILE_NAME);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function writeLockfile(dir, lock) {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, LOCKFILE_NAME);
  fs.writeFileSync(p, JSON.stringify(lock, null, 2) + '\n');
  return p;
}

/**
 * Keep a bounded history of lockfiles under `<dir>/.skillport/locks/`
 * for `skillport rollback`.
 */
export function pushLockHistory(dir, lock, maxHistory = 20) {
  const histDir = path.join(dir, '.skillport', 'locks');
  fs.mkdirSync(histDir, { recursive: true });
  const files = fs.readdirSync(histDir).filter((f) => f.endsWith('.json')).sort();
  const nextIdx = files.length;
  const name = `lock-${String(nextIdx).padStart(4, '0')}.json`;
  fs.writeFileSync(path.join(histDir, name), JSON.stringify(lock, null, 2));
  while (fs.readdirSync(histDir).length > maxHistory) {
    const oldest = fs.readdirSync(histDir).sort()[0];
    fs.unlinkSync(path.join(histDir, oldest));
  }
  return path.join(histDir, name);
}

export function listLockHistory(dir) {
  const histDir = path.join(dir, '.skillport', 'locks');
  if (!fs.existsSync(histDir)) return [];
  return fs.readdirSync(histDir).filter((f) => f.endsWith('.json')).sort();
}

/**
 * Rollback: restore previous lockfile (the last history entry before current).
 * Returns the restored lock or null.
 */
export function rollbackLock(dir) {
  const hist = listLockHistory(dir);
  if (hist.length === 0) {
    throw new SkillportError(CODES.REGISTRY_ERROR, 'no lockfile history to roll back to');
  }
  const prev = hist[hist.length - 1];
  const lock = JSON.parse(fs.readFileSync(path.join(dir, '.skillport', 'locks', prev), 'utf8'));
  writeLockfile(dir, lock);
  return { lock, from: prev };
}
