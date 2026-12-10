import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import {
  parseEnvelope,
  verifyEnvelope,
  validateManifest,
  scanFiles,
  sha256OfBuffer,
  canonicalJson,
} from '@skillport/core';
import { Store } from './store.js';

export function createApp({ dataDir = './data' } = {}) {
  const store = new Store(dataDir);
  const app = express();
  app.use(express.raw({ type: '*/*', limit: '20mb' }));

  const adminToken = store.bootstrapAdminToken();

  // ---- auth middleware ----
  function requireAuth(role) {
    return (req, res, next) => {
      const header = req.headers.authorization || '';
      const token = header.startsWith('Bearer ') ? header.slice(7) : null;
      if (!token) return res.status(401).json({ error: 'missing bearer token' });
      const info = store.lookupToken(token);
      if (!info) return res.status(401).json({ error: 'invalid token' });
      if (role === 'admin' && info.role !== 'admin') return res.status(403).json({ error: 'admin role required' });
      req.auth = { token, ...info };
      next();
    };
  }

  function checkNamespaceAccess(req, ns) {
    if (req.auth.role === 'admin') return true;
    if (req.auth.namespaces?.includes('*')) return true;
    return req.auth.namespaces?.includes(ns);
  }

  function audit(actor, action, extra = {}) {
    store.appendAudit({ timestamp: new Date().toISOString(), actor, action, ...extra });
  }

  // ---- health ----
  app.get('/api/v1/health', (_req, res) => {
    res.json({ ok: true, service: 'skillport-registry', version: '0.1.0' });
  });

  // ---- packages ----
  app.get('/api/v1/packages', (_req, res) => {
    res.json({ packages: store.listPackages() });
  });

  app.get('/api/v1/packages/:ns/:name', (req, res) => {
    const pkg = store.listPackages().find((p) => p.namespace === req.params.ns && p.name === req.params.name);
    if (!pkg) return res.status(404).json({ error: 'package not found' });
    res.json(pkg);
  });

  app.put('/api/v1/packages/:ns/:name/:version', requireAuth(), (req, res) => {
    const { ns, name, version } = req.params;
    if (!checkNamespaceAccess(req, ns)) {
      return res.status(403).json({ error: `no publish access to namespace "${ns}"` });
    }
    if (!req.body || req.body.length === 0) {
      return res.status(400).json({ error: 'request body must be the raw .skill bytes' });
    }
    const policy = store.getPolicy();
    if (req.body.length > policy.maxPackageBytes) {
      return res.status(413).json({ error: `package exceeds maxPackageBytes (${policy.maxPackageBytes})` });
    }

    let envelope;
    try {
      envelope = parseEnvelope(req.body);
    } catch (e) {
      return res.status(400).json({ error: `invalid package: ${e.message}` });
    }

    // manifest must match URL coordinates
    if (envelope.manifest.name !== name || envelope.manifest.version !== version) {
      return res.status(400).json({
        error: `manifest identity mismatch: package says ${envelope.manifest.name}@${envelope.manifest.version}, URL says ${name}@${version}`,
      });
    }

    // signature verification (author signature is mandatory)
    const v = verifyEnvelope(envelope);
    if (!v.ok) {
      audit(req.auth.token.slice(0, 10) + '…', 'publish_reject', { namespace: ns, name, version, detail: { reason: v.reason } });
      return res.status(400).json({ error: `signature verification failed: ${v.reason}` });
    }

    // admission scan
    const files = {};
    for (const [p, f] of Object.entries(envelope.files)) {
      files[p] = Buffer.from(f.content, 'base64').toString('utf8');
    }
    const manifest = validateManifest(envelope.manifest).manifest;
    const scan = scanFiles(manifest, files);
    const decision = store.admissionDecision(scan.level, policy);

    const existing = store.getPackageMeta(ns, name, version);
    if (existing) {
      return res.status(409).json({ error: `version ${version} already exists (versions are immutable)` });
    }

    const meta = {
      name,
      namespace: ns,
      version,
      status: decision,
      integrity: `sha256-${sha256OfBuffer(req.body)}`,
      signatureKeyId: v.verifiedKeyId,
      manifest,
      scan: { level: scan.level, findings: scan.findings },
      publisher: req.auth.role,
      publishedAt: new Date().toISOString(),
    };
    store.putPackage(ns, name, version, req.body, meta);
    audit(req.auth.token.slice(0, 10) + '…', decision === 'published' ? 'publish' : 'publish_held_for_review', {
      namespace: ns,
      name,
      version,
      decision,
      detail: { riskLevel: scan.level, findings: scan.findings.length },
    });

    res.status(decision === 'published' ? 201 : 202).json({
      status: decision,
      scan: { level: scan.level, findings: scan.findings },
      integrity: meta.integrity,
    });
  });

  app.get('/api/v1/packages/:ns/:name/:version/download', requireAuth(), (req, res) => {
    const { ns, name, version } = req.params;
    const meta = store.getPackageMeta(ns, name, version);
    if (!meta) return res.status(404).json({ error: 'package version not found' });
    if (meta.status === 'pending_review') {
      return res.status(403).json({ error: 'package is pending manual review and not installable yet' });
    }
    if (meta.status === 'rejected') {
      return res.status(403).json({ error: 'package was rejected by review' });
    }
    const bytes = store.getPackageBytes(ns, name, version);
    if (!bytes) return res.status(404).json({ error: 'package binary missing' });
    res.set('content-type', 'application/octet-stream');
    res.set('x-skillport-integrity', meta.integrity);
    res.send(bytes);
  });

  // ---- review queue (admin) ----
  app.get('/api/v1/reviews', requireAuth('admin'), (req, res) => {
    res.json({ reviews: store.listReviews(req.query.status || 'pending_review') });
  });

  app.post('/api/v1/reviews/:ns/:name/:version/:decision', requireAuth('admin'), (req, res) => {
    const { ns, name, version, decision } = req.params;
    if (!['approve', 'reject'].includes(decision)) {
      return res.status(400).json({ error: 'decision must be approve or reject' });
    }
    const meta = store.getPackageMeta(ns, name, version);
    if (!meta) return res.status(404).json({ error: 'package version not found' });
    if (meta.status !== 'pending_review') {
      return res.status(409).json({ error: `package is not pending review (status: ${meta.status})` });
    }
    const newStatus = decision === 'approve' ? 'published' : 'rejected';
    store.updateMeta(ns, name, version, {
      status: newStatus,
      reviewedAt: new Date().toISOString(),
      reviewedBy: req.auth.role,
    });
    audit(req.auth.token.slice(0, 10) + '…', 'review_' + decision, { namespace: ns, name, version, decision: newStatus });
    res.json({ status: newStatus });
  });

  // ---- policy (admin) ----
  app.get('/api/v1/policy', requireAuth('admin'), (_req, res) => res.json(store.getPolicy()));
  app.put('/api/v1/policy', requireAuth('admin'), (req, res) => {
    let patch = {};
    if (req.body) {
      try {
        patch = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : req.body);
      } catch {
        return res.status(400).json({ error: 'policy body must be JSON' });
      }
    }
    const policy = store.setPolicy(patch);
    audit(req.auth.token.slice(0, 10) + '…', 'policy_update', { detail: policy });
    res.json(policy);
  });

  // ---- audit export (admin) ----
  app.get('/api/v1/audit', requireAuth('admin'), (req, res) => {
    if (req.query.format === 'csv') {
      res.set('content-type', 'text/csv');
      return res.send(store.auditCsv());
    }
    res.json({ entries: store.readAudit() });
  });

  // expose bootstrap info (only for fresh data dirs; file exists only after bootstrap)
  app.get('/api/v1/bootstrap-info', (_req, res) => {
    const p = path.join(dataDir, 'admin-token.txt');
    if (!fs.existsSync(p)) return res.json({ bootstrapped: true });
    res.json({ bootstrapped: false, hint: 'initial admin token written to admin-token.txt in the data directory' });
  });

  return { app, store, adminToken };
}
