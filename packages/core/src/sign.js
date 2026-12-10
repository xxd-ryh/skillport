import crypto from 'node:crypto';
import { SkillportError, CODES } from './errors.js';
import { canonicalJson } from './manifest.js';

/**
 * Ed25519 signing for .skill packages.
 * Keys are stored/transported as base64 DER (spki for public, pkcs8 for private).
 * keyId = "sp1-" + first 16 hex chars of sha256(publicKeyDer).
 */

export function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubDer = publicKey.export({ type: 'spki', format: 'der' });
  const privDer = privateKey.export({ type: 'pkcs8', format: 'der' });
  return {
    publicKey: pubDer.toString('base64'),
    privateKey: privDer.toString('base64'),
    keyId: keyIdFromPublicKey(pubDer.toString('base64')),
  };
}

export function keyIdFromPublicKey(publicKeyB64) {
  const der = Buffer.from(publicKeyB64, 'base64');
  const hash = crypto.createHash('sha256').update(der).digest('hex');
  return `sp1-${hash.slice(0, 16)}`;
}

/** Payload = canonical JSON of {manifest, fileHashes}. Signature covers it. */
export function signPayload(payloadObj, privateKeyB64) {
  const key = crypto.createPrivateKey({
    key: Buffer.from(privateKeyB64, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
  const data = Buffer.from(canonicalJson(payloadObj), 'utf8');
  return crypto.sign(null, data, key).toString('base64');
}

export function verifyPayload(payloadObj, signatureB64, publicKeyB64) {
  try {
    const key = crypto.createPublicKey({
      key: Buffer.from(publicKeyB64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    const data = Buffer.from(canonicalJson(payloadObj), 'utf8');
    return crypto.verify(null, data, key, Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}

export function assertValidKeyMaterial({ publicKey, privateKey }) {
  if (!publicKey || !privateKey) {
    throw new SkillportError(CODES.SIGNATURE_MISSING, 'keypair material missing (publicKey/privateKey)');
  }
}
