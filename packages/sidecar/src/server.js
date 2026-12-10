import express from 'express';
import { Runtime } from './runtime.js';

export function createSidecar({ home, registryUrl = null, registryToken = null } = {}) {
  const runtime = new Runtime({ home, registryUrl, registryToken });
  const app = express();
  app.use(express.json());

  function audit(actor, action, extra = {}) {
    runtime.audit({ executor: actor, action, ...extra });
  }

  app.get('/api/v1/health', (_req, res) => {
    res.json({ ok: true, service: 'skillport-sidecar', version: '0.1.0' });
  });

  app.get('/api/v1/skills', (_req, res) => {
    res.json({ installed: runtime.installedSkills() });
  });

  /**
   * Execute: {skill: "name@version", action, params, executor?}
   * Decision flow: block -> 403 | approval -> 202 approval_required
   *                confirm -> 202 confirmation_required | allow -> run now
   */
  app.post('/api/v1/execute', async (req, res) => {
    const { skill: ref, action, params, executor } = req.body || {};
    if (!ref || !action) {
      return res.status(400).json({ error: 'body must include skill ("name@version") and action' });
    }
    try {
      await runtime.ensureInstalled(ref);
    } catch (e) {
      return res.status(404).json({ error: e.message });
    }
    const manifest = runtime.findInstalled(ref);
    const gate = runtime.gateAction(manifest, action, executor || 'unknown');
    const base = { skill: ref, action, gate };
    runtime.audit({
      skill: ref.split('@')[0],
      version: ref.split('@')[1],
      action,
      executor: executor || 'unknown',
      decision: gate.decision,
      result: gate.reason || gate.level,
    });

    if (gate.decision === 'block') {
      return res.status(403).json({ ...base, error: gate.reason });
    }

    if (gate.decision === 'confirm' || gate.decision === 'approval') {
      const state = runtime.getState();
      const kind = gate.decision === 'confirm' ? 'confirmations' : 'approvals';
      const id = (gate.decision === 'confirm' ? 'cfm-' : 'apr-') + Math.random().toString(16).slice(2, 12);
      state[kind][id] = { skill: ref, action, params: params ?? null, createdAt: new Date().toISOString(), executor: executor || 'unknown' };
      runtime.saveState(state);
      return res.status(202).json({
        ...base,
        status: gate.decision === 'confirm' ? 'confirmation_required' : 'approval_required',
        confirmationId: id,
        hint: gate.decision === 'confirm'
          ? 'POST /api/v1/confirm/:id to run, or /api/v1/confirm/:id with {"cancel": true}'
          : 'admin approval required: POST /api/v1/approve/:id',
      });
    }

    // allow -> run now
    try {
      const result = await runtime.execute(ref, action, params, { executor });
      const payload = { ...base, ...result };
      payload.status = result.status === 'ok' ? 'executed' : result.status;
      res.json(payload);
    } catch (e) {
      res.status(500).json({ ...base, error: e.message });
    }
  });

  app.post('/api/v1/confirm/:id', (req, res) => {
    const state = runtime.getState();
    const pending = state.confirmations[req.params.id];
    if (!pending) return res.status(404).json({ error: 'confirmation id not found' });
    if (req.body?.cancel) {
      delete state.confirmations[req.params.id];
      runtime.saveState(state);
      runtime.audit({ skill: pending.skill, action: pending.action, decision: 'confirm_cancelled', executor: pending.executor });
      return res.json({ status: 'cancelled' });
    }
    delete state.confirmations[req.params.id];
    runtime.saveState(state);
    const manifest = runtime.findInstalled(pending.skill);
    if (!manifest) return res.status(404).json({ error: 'skill no longer installed' });
    const gate = runtime.gateAction(manifest, pending.action, pending.executor);
    if (gate.decision === 'block') return res.status(403).json({ error: gate.reason });
    runtime.execute(pending.skill, pending.action, pending.params, { executor: 'confirmed:' + pending.executor })
      .then((result) => {
        const payload = { ...result };
        payload.status = result.status === 'ok' ? 'executed' : result.status;
        res.json(payload);
      })
      .catch((e) => res.status(500).json({ error: e.message }));
  });

  app.post('/api/v1/approve/:id', (req, res) => {
    // MVP: approval endpoint is admin-scoped at the network/gateway layer;
    // sidecar accepts a header X-Skillport-Approver for the audit trail.
    const approver = req.headers['x-skillport-approver'];
    if (!approver) return res.status(401).json({ error: 'X-Skillport-Approver header required' });
    const state = runtime.getState();
    const pending = state.approvals[req.params.id];
    if (!pending) return res.status(404).json({ error: 'approval id not found' });
    if (req.body?.reject) {
      delete state.approvals[req.params.id];
      runtime.saveState(state);
      runtime.audit({ skill: pending.skill, action: pending.action, decision: 'approval_rejected', executor: approver });
      return res.json({ status: 'rejected' });
    }
    delete state.approvals[req.params.id];
    runtime.saveState(state);
    runtime.audit({ skill: pending.skill, action: pending.action, decision: 'approval_granted', executor: approver });
    const manifest = runtime.findInstalled(pending.skill);
    if (!manifest) return res.status(404).json({ error: 'skill no longer installed' });
    runtime.execute(pending.skill, pending.action, pending.params, { executor: 'approved:' + approver })
      .then((result) => {
        const payload = { ...result };
        payload.status = result.status === 'ok' ? 'executed' : result.status;
        res.json(payload);
      })
      .catch((e) => res.status(500).json({ error: e.message }));
  });

  app.get('/api/v1/pending', (_req, res) => {
    const state = runtime.getState();
    res.json({ confirmations: state.confirmations, approvals: state.approvals });
  });

  app.get('/api/v1/policy', (_req, res) => res.json(runtime.getPolicy()));
  app.put('/api/v1/policy', (req, res) => {
    let patch = {};
    try {
      patch = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    } catch {
      return res.status(400).json({ error: 'policy body must be JSON' });
    }
    res.json(runtime.setPolicy(patch));
  });

  app.get('/api/v1/audit', (req, res) => {
    if (req.query.format === 'csv') {
      res.set('content-type', 'text/csv');
      return res.send(runtime.auditCsv());
    }
    res.json({ entries: runtime.readAudit() });
  });

  return { app, runtime };
}
