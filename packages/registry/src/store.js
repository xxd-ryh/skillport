import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * File-based storage for single-instance self-host pilot deployment.
 * Layout:
 *   <dataDir>/
 *     tokens.json                     auth tokens
 *     policy.json                     admission policy
 *     audit.jsonl                     audit trail (append-only)
 *     packages/<ns>/<name>/<version>.skill        binary package
 *     packages/<ns>/<name>/<version>.meta.json    metadata + scan + status
 */

export const DEFAULT_POLICY = {
  // admission: packages whose effective risk >= reviewAt are held for manual review
  reviewAt: 'high',
  autoPublish: ['low', 'medium'],
  maxPackageBytes: 10 * 1024 * 1024,
};

const LEVEL_RANK = { low: 0, medium: 1, high: 2 };

export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    fs.mkdirSync(path.join(dataDir, 'packages'), { recursive: true });
    this.#ensureFile('policy.json', DEFAULT_POLICY);
    this.#ensureFile('tokens.json', null);
    this.#ensureFile('audit.jsonl', '');
  }

  #ensureFile(name, defaultContent) {
    const p = path.join(this.dataDir, name);
    if (!fs.existsSync(p)) {
      fs.writeFileSync(p, defaultContent === null ? '{}' : (typeof defaultContent === 'string' ? defaultContent : JSON.stringify(defaultContent, null, 2)));
    }
  }

  // ---- policy ----
  getPolicy() {
    return JSON.parse(fs.readFileSync(path.join(this.dataDir, 'policy.json'), 'utf8'));
  }

  setPolicy(patch) {
    const policy = { ...this.getPolicy(), ...patch };
    fs.writeFileSync(path.join(this.dataDir, 'policy.json'), JSON.stringify(policy, null, 2));
    return policy;
  }

  // ---- tokens ----
  getTokens() {
    const p = path.join(this.dataDir, 'tokens.json');
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  }

  saveTokens(tokens) {
    fs.writeFileSync(path.join(this.dataDir, 'tokens.json'), JSON.stringify(tokens, null, 2));
  }

  /** Bootstrap: create an admin token if none exists. Returns token or null. */
  bootstrapAdminToken() {
    const tokens = this.getTokens();
    if (Object.keys(tokens).length > 0) return null;
    const token = 'spat-' + crypto.randomBytes(24).toString('hex');
    this.saveTokens({
      [token]: { role: 'admin', namespaces: ['*'], createdAt: new Date().toISOString() },
    });
    const secretFile = path.join(this.dataDir, 'admin-token.txt');
    fs.writeFileSync(secretFile, token + '\n');
    return { token, secretFile };
  }

  lookupToken(token) {
    return this.getTokens()[token] || null;
  }

  // ---- packages ----
  #pkgDir(ns, name) {
    return path.join(this.dataDir, 'packages', ns, name);
  }

  putPackage(ns, name, version, skillBuffer, meta) {
    const dir = this.#pkgDir(ns, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${version}.skill`), skillBuffer);
    fs.writeFileSync(path.join(dir, `${version}.meta.json`), JSON.stringify(meta, null, 2));
  }

  getPackageMeta(ns, name, version) {
    const p = path.join(this.#pkgDir(ns, name), `${version}.meta.json`);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  }

  getPackageBytes(ns, name, version) {
    const p = path.join(this.#pkgDir(ns, name), `${version}.skill`);
    if (!fs.existsSync(p)) return null;
    return fs.readFileSync(p);
  }

  listPackages() {
    const base = path.join(this.dataDir, 'packages');
    const out = [];
    if (!fs.existsSync(base)) return out;
    for (const ns of fs.readdirSync(base)) {
      for (const name of fs.readdirSync(path.join(base, ns))) {
        const versions = {};
        for (const f of fs.readdirSync(path.join(base, ns, name))) {
          if (f.endsWith('.meta.json')) {
            const version = f.replace(/\.meta\.json$/, '');
            versions[version] = JSON.parse(fs.readFileSync(path.join(base, ns, name, f), 'utf8')).manifest;
          }
        }
        out.push({ namespace: ns, name, versions });
      }
    }
    return out;
  }

  updateMeta(ns, name, version, patch) {
    const meta = { ...this.getPackageMeta(ns, name, version), ...patch };
    fs.writeFileSync(path.join(this.#pkgDir(ns, name), `${version}.meta.json`), JSON.stringify(meta, null, 2));
    return meta;
  }

  listReviews(status = 'pending_review') {
    const out = [];
    for (const pkg of this.listPackages()) {
      for (const [version, manifest] of Object.entries(pkg.versions)) {
        const meta = this.getPackageMeta(pkg.namespace, pkg.name, version);
        if (meta && meta.status === status) {
          out.push({ namespace: pkg.namespace, name: pkg.name, version, scan: meta.scan, reviewedAt: null });
        }
      }
    }
    return out;
  }

  // ---- audit ----
  appendAudit(entry) {
    fs.appendFileSync(path.join(this.dataDir, 'audit.jsonl'), JSON.stringify(entry) + '\n');
  }

  readAudit() {
    const raw = fs.readFileSync(path.join(this.dataDir, 'audit.jsonl'), 'utf8').trim();
    if (!raw) return [];
    return raw.split('\n').map((l) => JSON.parse(l));
  }

  auditCsv() {
    const rows = this.readAudit();
    const header = 'timestamp,actor,action,namespace,name,version,decision,detail';
    const lines = rows.map((r) =>
      [r.timestamp, r.actor, r.action, r.namespace || '', r.name || '', r.version || '', r.decision || '', JSON.stringify(r.detail || {})]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(',')
    );
    return [header, ...lines].join('\n');
  }

  admissionDecision(scanLevel, policy) {
    if (LEVEL_RANK[scanLevel] >= LEVEL_RANK[policy.reviewAt]) return 'pending_review';
    return 'published';
  }
}
