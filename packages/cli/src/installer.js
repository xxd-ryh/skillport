import fs from 'node:fs';
import path from 'node:path';
import {
  parseEnvelope,
  verifyEnvelope,
  extractEnvelope,
  sha256OfBuffer,
  buildLockfile,
  readLockfile,
  writeLockfile,
  pushLockHistory,
  rollbackLock,
  resolveDependencies,
  SkillportError,
  CODES,
} from '@skillport/core';
import { RegistryClient } from './registry.js';

export const SKILLS_DIR_NAME = 'skills';

export function skillsDir(projectDir) {
  return path.join(projectDir, SKILLS_DIR_NAME);
}

/**
 * Install a skill from registry or local .skill file into <projectDir>/skills.
 * Returns { name, version, integrity, extractedPath }.
 */
export async function installSkill(projectDir, spec, { namespace = 'default', registry } = {}) {
  let envelope;
  let integrity;
  let source;

  if (spec.endsWith('.skill') && fs.existsSync(spec)) {
    const buf = fs.readFileSync(spec);
    integrity = sha256OfBuffer(buf);
    envelope = parseEnvelope(buf);
    source = 'local';
  } else {
    const [name, version] = parseSpec(spec);
    const client = registry || new RegistryClient();
    const buf = await client.download(namespace, name, version);
    integrity = sha256OfBuffer(buf);
    envelope = parseEnvelope(buf);
    source = `registry:${namespace}`;
  }

  const v = verifyEnvelope(envelope);
  if (!v.ok) {
    throw new SkillportError(CODES.SIGNATURE_INVALID, `package signature/integrity invalid: ${v.reason}`);
  }

  const name = envelope.manifest.name;
  const version = envelope.manifest.version;
  const target = path.join(skillsDir(projectDir), name, version);
  extractEnvelope(envelope, target);
  return { name, version, integrity, envelope, source, extractedPath: target };
}

export function parseSpec(spec) {
  const at = spec.lastIndexOf('@');
  if (at <= 0) {
    throw new SkillportError(CODES.SEMVER_PARSE, `install spec must be name@version (got "${spec}")`);
  }
  return [spec.slice(0, at), spec.slice(at + 1)];
}

/**
 * Install with dependency resolution from registry metadata, then write lockfile.
 */
export async function installWithDeps(projectDir, spec, { namespace = 'default', registry } = {}) {
  const client = registry || new RegistryClient();

  // First install root to learn its deps.
  const rootInstall = await installSkill(projectDir, spec, { namespace, registry: client });
  const rootManifest = rootInstall.envelope.manifest;
  const installed = new Map([[rootManifest.name, rootInstall]]);

  if (Object.keys(rootManifest.dependencies || {}).length > 0) {
    // gather available versions for deps from registry metadata
    const available = {};
    for (const depName of Object.keys(rootManifest.dependencies)) {
      try {
        const meta = await client.metadata(namespace, depName);
        available[depName] = meta.versions || {};
      } catch (e) {
        available[depName] = {};
      }
    }
    const { resolved, conflicts, missing } = resolveDependencies(rootManifest, available);
    if (conflicts.length > 0) {
      throw new SkillportError(
        CODES.DEP_CONFLICT,
        `dependency conflict for "${conflicts[0].name}": ${conflicts[0].ranges.map((r) => `${r.range} (required by ${r.requiredBy})`).join(', ')}`,
        conflicts[0]
      );
    }
    if (missing.length > 0) {
      throw new SkillportError(
        CODES.DEP_MISSING,
        `missing dependency "${missing[0].name}" (required by ${missing[0].requiredBy.join(', ')}) in namespace ${namespace}`,
        missing[0]
      );
    }
    for (const [depName, { version }] of resolved.entries()) {
      const depInstall = await installSkill(projectDir, `${depName}@${version}`, { namespace, registry: client });
      installed.set(depName, depInstall);
    }
  }

  // build lockfile from everything installed
  const integrityMap = {};
  const resolvedMap = new Map();
  for (const [n, inst] of installed.entries()) {
    integrityMap[`${n}@${inst.version}`] = inst.integrity;
    resolvedMap.set(n, { version: inst.version, manifest: inst.envelope.manifest });
  }
  const lock = buildLockfile(resolvedMap, integrityMap, { name: rootManifest.name, version: rootManifest.version });

  const previous = readLockfile(projectDir);
  if (previous) pushLockHistory(projectDir, previous);
  writeLockfile(projectDir, lock);
  return { lock, installed: [...installed.values()] };
}

export function rollback(projectDir) {
  return rollbackLock(projectDir);
}

/** Remove installed skill dirs not present in current lockfile. */
export function pruneUnlocked(projectDir, lock) {
  const root = skillsDir(projectDir);
  if (!fs.existsSync(root)) return [];
  const wanted = new Set(Object.keys(lock.packages || {}).map((k) => k.split('@')[0]));
  const removed = [];
  for (const name of fs.readdirSync(root)) {
    if (!wanted.has(name)) {
      fs.rmSync(path.join(root, name), { recursive: true, force: true });
      removed.push(name);
    }
  }
  return removed;
}
