/**
 * SkillPort error taxonomy.
 * Codes are stable identifiers — callers may branch on them.
 */
export class SkillportError extends Error {
  /**
   * @param {string} code - stable machine-readable code, e.g. MANIFEST_INVALID
   * @param {string} message - human-readable message
   * @param {object} [details]
   */
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'SkillportError';
    this.code = code;
    this.details = details;
  }
}

export const CODES = {
  MANIFEST_INVALID: 'MANIFEST_INVALID',
  MANIFEST_MISSING: 'MANIFEST_MISSING',
  PATH_UNSAFE: 'PATH_UNSAFE',
  SEMVER_PARSE: 'SEMVER_PARSE',
  RANGE_PARSE: 'RANGE_PARSE',
  DEP_CONFLICT: 'DEP_CONFLICT',
  DEP_MISSING: 'DEP_MISSING',
  SIGNATURE_INVALID: 'SIGNATURE_INVALID',
  SIGNATURE_MISSING: 'SIGNATURE_MISSING',
  PACKAGE_CORRUPT: 'PACKAGE_CORRUPT',
  INTEGRITY_MISMATCH: 'INTEGRITY_MISMATCH',
  REGISTRY_ERROR: 'REGISTRY_ERROR',
  SIDECAR_ERROR: 'SIDECAR_ERROR',
  ACTION_BLOCKED: 'ACTION_BLOCKED',
};
