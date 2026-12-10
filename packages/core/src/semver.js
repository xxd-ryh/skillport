import { SkillportError, CODES } from './errors.js';

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)$/;

/** Strict x.y.z semver (prerelease tags out of scope for MVP v0.1). */
export function parseVersion(v) {
  const m = VERSION_RE.exec(v);
  if (!m) {
    throw new SkillportError(CODES.SEMVER_PARSE, `invalid semver version: "${v}"`);
  }
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (const k of ['major', 'minor', 'patch']) {
    if (pa[k] !== pb[k]) return pa[k] < pb[k] ? -1 : 1;
  }
  return 0;
}

/**
 * Parse a supported version range:
 *   "1.2.3"  exact
 *   "^1.2.3" caret  (>=1.2.3 <2.0.0; 0.x caret keeps minor pin: ^0.2.3 => >=0.2.3 <0.3.0)
 *   "~1.2.3" tilde  (>=1.2.3 <1.3.0)
 *   "*"      any
 */
export function parseRange(range) {
  const r = String(range).trim();
  if (r === '*') return { type: 'any' };
  let m = /^(\d+)\.(\d+)\.(\d+)$/.exec(r);
  if (m) return { type: 'exact', major: +m[1], minor: +m[2], patch: +m[3], raw: r };
  m = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(r);
  if (m) return { type: 'caret', major: +m[1], minor: +m[2], patch: +m[3], raw: r };
  m = /^~(\d+)\.(\d+)\.(\d+)$/.exec(r);
  if (m) return { type: 'tilde', major: +m[1], minor: +m[2], patch: +m[3], raw: r };
  throw new SkillportError(CODES.RANGE_PARSE, `unsupported version range: "${range}" (supported: exact, ^x.y.z, ~x.y.z, *)`);
}

export function satisfies(version, range) {
  const parsed = parseVersion(version);
  const rng = parseRange(range);
  switch (rng.type) {
    case 'any':
      return true;
    case 'exact':
      return version === rng.raw;
    case 'caret': {
      if (parsed.major !== rng.major) return false;
      if (rng.major > 0) return true;
      // 0.x caret: require same minor
      return parsed.minor === rng.minor;
    }
    case 'tilde':
      return parsed.major === rng.major && parsed.minor === rng.minor;
    default:
      return false;
  }
}

/**
 * Resolve a dependency graph.
 *
 * @param {object} root - root manifest with `dependencies` {name: range}
 * @param {object} available - { name: { version: manifest } } all known versions
 * @returns {{ resolved: Map<string, {version, manifest}>, conflicts: Array, missing: Array }}
 */
export function resolveDependencies(root, available) {
  const constraints = new Map(); // name -> [{range, from}]
  const queue = [{ name: root.name, deps: root.dependencies || {}, from: root.name }];
  const seen = new Set();

  while (queue.length > 0) {
    const { name, deps, from } = queue.shift();
    for (const [dep, range] of Object.entries(deps)) {
      if (!constraints.has(dep)) constraints.set(dep, []);
      constraints.get(dep).push({ range, from });
      const key = `${dep}`;
      if (!seen.has(key)) {
        seen.add(key);
        const versions = available[dep] || {};
        // pick versions from highest to lowest for traversal order stability
        const sorted = Object.keys(versions).sort(compareVersions).reverse();
        for (const v of sorted) {
          queue.push({ name: dep, deps: versions[v].dependencies || {}, from: `${name}@${v}` });
        }
      }
    }
  }

  const resolved = new Map();
  const conflicts = [];
  const missing = [];

  for (const [dep, cons] of constraints.entries()) {
    const versions = available[dep] || {};
    if (Object.keys(versions).length === 0) {
      missing.push({ name: dep, requiredBy: cons.map((c) => c.from) });
      continue;
    }
    const satisfying = Object.keys(versions)
      .filter((v) => cons.every((c) => satisfies(v, c.range)))
      .sort(compareVersions);
    if (satisfying.length === 0) {
      conflicts.push({
        name: dep,
        ranges: cons.map((c) => ({ range: c.range, requiredBy: c.from })),
        available: Object.keys(versions).sort(compareVersions),
      });
    } else {
      resolved.set(dep, { version: satisfying[satisfying.length - 1], manifest: versions[satisfying[satisfying.length - 1]] });
    }
  }

  return { resolved, conflicts, missing };
}
