import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { SkillportError, CODES } from './errors.js';
import { assertValidManifest, canonicalJson } from './manifest.js';
import { signPayload, verifyPayload, keyIdFromPublicKey } from './sign.js';

export const PACK_FORMAT = 'skillport.skill';
export const PACK_FORMAT_VERSION = 1;

const DEFAULT_EXCLUDES = [
  'skill.lock.json',
  '.git',
  '.skillport',
  'node_modules',
  '.DS_Store',
  'Thumbs.db',
];

function safeRelPath(p) {
  if (path.isAbsolute(p) || /^[a-zA-Z]:/.test(p) || p.split(/[\\/]/).includes('..')) {
    throw new SkillportError(CODES.PATH_UNSAFE, `unsafe path in package: "${p}"`);
  }
  return p.split(path.sep).join('/');
}

/**
 * Build an unsigned package envelope from a skill directory.
 * Envelope: { format, formatVersion, manifest, files: {path: {content(b64), sha256}} }
 */
export function buildEnvelope(dir, { excludes = [] } = {}) {
  const manifestPath = path.join(dir, 'skill.manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new SkillportError(CODES.MANIFEST_MISSING, `skill.manifest.json not found in ${dir}`);
  }
  const manifest = assertValidManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));

  const files = {};
  const excludeSet = new Set([...DEFAULT_EXCLUDES, ...excludes]);

  const walk = (cur, rel) => {
    for (const name of fs.readdirSync(cur)) {
      if (excludeSet.has(name)) continue;
      const abs = path.join(cur, name);
      const relPath = safeRelPath(rel ? path.join(rel, name) : name);
      const stat = fs.statSync(abs);
      if (stat.isDirectory()) {
        walk(abs, relPath);
      } else if (stat.isFile()) {
        const buf = fs.readFileSync(abs);
        files[relPath] = {
          content: buf.toString('base64'),
          sha256: crypto.createHash('sha256').update(buf).digest('hex'),
        };
      }
    }
  };
  walk(dir, '');

  // entry.main must exist in package
  if (!files[manifest.entry.main]) {
    throw new SkillportError(CODES.MANIFEST_INVALID, `entry.main "${manifest.entry.main}" not found in package files`);
  }

  return { format: PACK_FORMAT, formatVersion: PACK_FORMAT_VERSION, manifest, files };
}

/** Payload = canonical JSON of {manifest (signature-stripped), fileHashes}. Signature covers it. */
export function signaturePayload(envelope) {
  const manifest = JSON.parse(JSON.stringify(envelope.manifest));
  delete manifest.signature;
  const fileHashes = {};
  for (const [p, f] of Object.entries(envelope.files)) fileHashes[p] = f.sha256;
  return { manifest, fileHashes };
}

/**
 * Sign an envelope in place (adds manifest.signature).
 * @param {object} envelope
 * @param {string} privateKeyB64
 * @param {string} [publicKeyB64] - defaults to deriving nothing; must be provided
 */
export function signEnvelope(envelope, { privateKey, publicKey }) {
  const payload = signaturePayload(envelope);
  const value = signPayload(payload, privateKey);
  envelope.manifest.signature = {
    algorithm: 'ed25519',
    publicKey,
    keyId: keyIdFromPublicKey(publicKey),
    value,
  };
  return envelope;
}

/**
 * Verify envelope signature and file integrity.
 * @returns {{ ok: boolean, reason?: string, verifiedKeyId?: string }}
 */
export function verifyEnvelope(envelope) {
  if (!envelope || envelope.format !== PACK_FORMAT) {
    return { ok: false, reason: 'not a skillport .skill envelope' };
  }
  const sig = envelope.manifest?.signature;
  if (!sig || !sig.value || !sig.publicKey) {
    return { ok: false, reason: 'signature missing' };
  }
  // file integrity first
  for (const [p, f] of Object.entries(envelope.files || {})) {
    const buf = Buffer.from(f.content, 'base64');
    const actual = crypto.createHash('sha256').update(buf).digest('hex');
    if (actual !== f.sha256) {
      return { ok: false, reason: `file integrity mismatch: ${p}` };
    }
  }
  const payload = signaturePayload(envelope);
  const ok = verifyPayload(payload, sig.value, sig.publicKey);
  if (!ok) return { ok: false, reason: 'signature verification failed' };
  const expectedKeyId = keyIdFromPublicKey(sig.publicKey);
  if (sig.keyId && sig.keyId !== expectedKeyId) {
    return { ok: false, reason: 'keyId does not match publicKey' };
  }
  return { ok: true, verifiedKeyId: expectedKeyId };
}

/** Serialize to .skill binary (gzip of canonical JSON). Deterministic. */
export function serializeEnvelope(envelope) {
  return zlib.gzipSync(Buffer.from(canonicalJson(envelope), 'utf8'));
}

export function parseEnvelope(buffer) {
  let raw;
  try {
    raw = zlib.gunzipSync(buffer);
  } catch {
    // allow raw JSON too (registry may store un-compressed)
    raw = buffer;
  }
  let envelope;
  try {
    envelope = JSON.parse(raw.toString('utf8'));
  } catch (e) {
    throw new SkillportError(CODES.PACKAGE_CORRUPT, 'package is not valid JSON/gzip envelope');
  }
  if (!envelope || envelope.format !== PACK_FORMAT) {
    throw new SkillportError(CODES.PACKAGE_CORRUPT, 'package envelope format unrecognized');
  }
  return envelope;
}

/** Write .skill file to outPath. */
export function writePack(envelope, outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, serializeEnvelope(envelope));
  return outPath;
}

export function readPack(packPath) {
  return parseEnvelope(fs.readFileSync(packPath));
}

/** Extract envelope files into target dir. */
export function extractEnvelope(envelope, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const [p, f] of Object.entries(envelope.files)) {
    const abs = path.join(targetDir, p);
    if (!abs.startsWith(path.resolve(targetDir) + path.sep) && abs !== path.resolve(targetDir)) {
      throw new SkillportError(CODES.PATH_UNSAFE, `extraction path escape: ${p}`);
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, Buffer.from(f.content, 'base64'));
  }
  fs.writeFileSync(path.join(targetDir, 'skill.manifest.json'), JSON.stringify(envelope.manifest, null, 2));
  return targetDir;
}

export function sha256OfBuffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
