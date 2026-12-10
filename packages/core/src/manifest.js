import { SkillportError, CODES } from './errors.js';

export const MANIFEST_VERSION = '0.1';
export const RUNTIMES = ['node'];
export const RISK_LEVELS = ['low', 'medium', 'high'];

const NAME_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isStringArray(v) {
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0);
}

/**
 * Validate a parsed skill.manifest.json object.
 * @returns {{ ok: boolean, errors: string[], manifest: object|null }}
 */
export function validateManifest(obj) {
  const errors = [];
  const push = (msg) => errors.push(msg);

  if (!isPlainObject(obj)) {
    return { ok: false, errors: ['manifest must be a JSON object'], manifest: null };
  }

  if (obj.manifestVersion !== MANIFEST_VERSION) {
    push(`manifestVersion must be "${MANIFEST_VERSION}" (got ${JSON.stringify(obj.manifestVersion)})`);
  }

  if (typeof obj.name !== 'string' || !NAME_RE.test(obj.name)) {
    push(`name must match ${NAME_RE} (lowercase, 2-64 chars): got ${JSON.stringify(obj.name)}`);
  }

  if (typeof obj.version !== 'string' || !SEMVER_RE.test(obj.version)) {
    push(`version must be strict semver x.y.z: got ${JSON.stringify(obj.version)}`);
  }

  if (typeof obj.description !== 'string' || obj.description.trim().length === 0) {
    push('description must be a non-empty string');
  }

  if (!isPlainObject(obj.author) || typeof obj.author.name !== 'string' || !obj.author.name) {
    push('author must be an object with a non-empty "name"');
  }

  if (typeof obj.license !== 'string' || !obj.license) {
    push('license must be a non-empty string (SPDX identifier recommended)');
  }

  // entry
  const entry = obj.entry;
  if (!isPlainObject(entry)) {
    push('entry must be an object');
  } else {
    if (!RUNTIMES.includes(entry.runtime)) {
      push(`entry.runtime must be one of ${JSON.stringify(RUNTIMES)}`);
    }
    if (typeof entry.main !== 'string' || !entry.main) {
      push('entry.main must be a non-empty string (relative path)');
    } else {
      if (entry.main.includes('..') || entry.main.startsWith('/') || /^[a-zA-Z]:/.test(entry.main)) {
        push('entry.main must be a relative path without ".." and without leading slash/drive letter');
      }
      if (entry.runtime === 'node' && !entry.main.endsWith('.js')) {
        push('entry.main for node runtime must be a .js file');
      }
    }
    if (!isStringArray(entry.actions) || entry.actions.length === 0) {
      push('entry.actions must be a non-empty array of action names');
    } else {
      const seen = new Set();
      for (const a of entry.actions) {
        if (!/^[a-z][a-z0-9_-]{0,63}$/.test(a)) {
          push(`action name "${a}" must match ^[a-z][a-z0-9_-]{0,63}$`);
        }
        if (seen.has(a)) push(`duplicate action "${a}"`);
        seen.add(a);
      }
    }
  }

  // permissions (optional but shape-validated)
  if (obj.permissions !== undefined) {
    const p = obj.permissions;
    if (!isPlainObject(p)) {
      push('permissions must be an object when present');
    } else {
      if (p.filesystem !== undefined) {
        const fsx = p.filesystem;
        if (!isPlainObject(fsx)) push('permissions.filesystem must be an object');
        else {
          for (const key of ['read', 'write']) {
            if (fsx[key] !== undefined && !isStringArray(fsx[key])) {
              push(`permissions.filesystem.${key} must be an array of relative path strings`);
            } else if (isStringArray(fsx[key])) {
              for (const path of fsx[key]) {
                if (path.includes('..')) push(`permissions.filesystem.${key} path "${path}" must not contain ".."`);
              }
            }
          }
        }
      }
      if (p.network !== undefined) {
        const net = p.network;
        if (!isPlainObject(net) || (net.allow !== undefined && !isStringArray(net.allow))) {
          push('permissions.network.allow must be an array of hostnames');
        } else if (isStringArray(net.allow)) {
          for (const host of net.allow) {
            if (!/^[a-z0-9*.-]+\.[a-z]{2,}$/i.test(host) && host !== 'localhost') {
              push(`permissions.network.allow host "${host}" does not look like a hostname`);
            }
          }
        }
      }
      if (p.credentials !== undefined && !isStringArray(p.credentials)) {
        push('permissions.credentials must be an array of env var names');
      }
      if (p.commands !== undefined && !isStringArray(p.commands)) {
        push('permissions.commands must be an array of executable names');
      }
    }
  }

  // risk
  const selfAssessed = obj.risk && obj.risk.selfAssessed;
  if (selfAssessed !== undefined && !RISK_LEVELS.includes(selfAssessed)) {
    push(`risk.selfAssessed must be one of ${JSON.stringify(RISK_LEVELS)}`);
  }

  // dependencies
  if (obj.dependencies !== undefined) {
    if (!isPlainObject(obj.dependencies)) {
      push('dependencies must be an object mapping skill name -> version range');
    } else {
      for (const [dep, range] of Object.entries(obj.dependencies)) {
        if (!NAME_RE.test(dep)) push(`dependency name "${dep}" must match ${NAME_RE}`);
        if (typeof range !== 'string' || !range) push(`dependency "${dep}" range must be a non-empty string`);
      }
    }
  }

  const manifest = errors.length === 0 ? normalizeManifest(obj) : null;
  return { ok: errors.length === 0, errors, manifest };
}

/**
 * Apply defaults and strip the signature block (signature is metadata for
 * verification, not part of the authored manifest).
 */
export function normalizeManifest(obj) {
  const m = JSON.parse(JSON.stringify(obj));
  m.risk = m.risk || {};
  if (!m.risk.selfAssessed) m.risk.selfAssessed = 'medium';
  m.permissions = m.permissions || {};
  m.permissions.filesystem = m.permissions.filesystem || { read: ['./'], write: [] };
  if (!m.permissions.filesystem.read) m.permissions.filesystem.read = ['./'];
  if (!m.permissions.filesystem.write) m.permissions.filesystem.write = [];
  m.permissions.network = m.permissions.network || { allow: [] };
  if (!m.permissions.network.allow) m.permissions.network.allow = [];
  m.permissions.credentials = m.permissions.credentials || [];
  m.permissions.commands = m.permissions.commands || [];
  m.dependencies = m.dependencies || {};
  delete m.signature;
  return m;
}

export function assertValidManifest(obj) {
  const result = validateManifest(obj);
  if (!result.ok) {
    throw new SkillportError(CODES.MANIFEST_INVALID, 'manifest validation failed', { errors: result.errors });
  }
  return result.manifest;
}

/** Stable, key-sorted JSON for hashing/signing. */
export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonicalize(value[k])])
    );
  }
  return value;
}
