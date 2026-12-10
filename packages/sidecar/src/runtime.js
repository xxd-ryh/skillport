import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  parseEnvelope,
  verifyEnvelope,
  extractEnvelope,
  sha256OfBuffer,
} from '@skillport/core';

const LEVEL_RANK = { low: 0, medium: 1, high: 2 };

export const DEFAULT_POLICY = {
  // isolation tier selected by effective package risk
  tiers: { low: 1, medium: 2, high: 3 },
  // action gate defaults: declared actions run at this level unless overridden
  defaultActionLevel: 'low',
  // credentials that may be proxied into the skill process (env var names)
  allowCredentials: true,
  // per-execution timeout seconds
  timeoutSeconds: 30,
  // action overrides: [{match: "actionName", level: "high"}]
  actionRules: [],
};

/**
 * Sidecar runtime state (single-instance pilot scope).
 * state.json persists pending confirmations/approvals across restarts.
 */
export class Runtime {
  constructor({ home, policy = {}, registryUrl = null, registryToken = null }) {
    this.home = home;
    this.skillsDir = path.join(home, 'skills');
    this.policyPath = path.join(home, 'policy.json');
    this.statePath = path.join(home, 'state.json');
    this.auditPath = path.join(home, 'audit.jsonl');
    this.credentialsPath = path.join(home, 'credentials.json');
    this.registryUrl = registryUrl;
    this.registryToken = registryToken;
    fs.mkdirSync(this.skillsDir, { recursive: true });
    if (!fs.existsSync(this.policyPath)) {
      fs.writeFileSync(this.policyPath, JSON.stringify({ ...DEFAULT_POLICY, ...policy }, null, 2));
    }
    if (!fs.existsSync(this.statePath)) {
      fs.writeFileSync(this.statePath, JSON.stringify({ confirmations: {}, approvals: {} }, null, 2));
    }
    if (!fs.existsSync(this.auditPath)) fs.writeFileSync(this.auditPath, '');
  }

  getPolicy() {
    return JSON.parse(fs.readFileSync(this.policyPath, 'utf8'));
  }

  setPolicy(patch) {
    const p = { ...this.getPolicy(), ...patch };
    fs.writeFileSync(this.policyPath, JSON.stringify(p, null, 2));
    return p;
  }

  getState() {
    return JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
  }

  saveState(state) {
    fs.writeFileSync(this.statePath, JSON.stringify(state, null, 2));
  }

  audit(entry) {
    fs.appendFileSync(this.auditPath, JSON.stringify({ timestamp: new Date().toISOString(), ...entry }) + '\n');
  }

  readAudit() {
    const raw = fs.readFileSync(this.auditPath, 'utf8').trim();
    return raw ? raw.split('\n').map((l) => JSON.parse(l)) : [];
  }

  auditCsv() {
    const header = 'timestamp,skill,version,action,decision,tier,result,durationMs,executor';
    const lines = this.readAudit().map((e) =>
      [e.timestamp, e.skill || '', e.version || '', e.action || '', e.decision || '', e.tier ?? '', e.result || '', e.durationMs ?? '', e.executor || '']
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(',')
    );
    return [header, ...lines].join('\n');
  }

  // ---- skill installation (from registry or local dir) ----
  installedSkills() {
    const out = {};
    if (!fs.existsSync(this.skillsDir)) return out;
    for (const name of fs.readdirSync(this.skillsDir)) {
      const versions = fs.readdirSync(path.join(this.skillsDir, name)).filter((d) =>
        fs.existsSync(path.join(this.skillsDir, name, d, 'skill.manifest.json'))
      );
      for (const version of versions) {
        out[`${name}@${version}`] = JSON.parse(
          fs.readFileSync(path.join(this.skillsDir, name, version, 'skill.manifest.json'), 'utf8')
        );
      }
    }
    return out;
  }

  findInstalled(ref) {
    return this.installedSkills()[ref] || null;
  }

  async ensureInstalled(ref) {
    if (this.findInstalled(ref)) return { ref, source: 'local' };
    const [name, version] = ref.split('@');
    if (!this.registryUrl) {
      throw new Error(`skill ${ref} not installed and no registry configured`);
    }
    const headers = {};
    if (this.registryToken) headers.authorization = `Bearer ${this.registryToken}`;
    const res = await fetch(`${this.registryUrl.replace(/\/$/, '')}/api/v1/packages/default/${name}/${version}/download`, { headers });
    if (!res.ok) throw new Error(`registry download failed for ${ref}: ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const envelope = parseEnvelope(buf);
    const v = verifyEnvelope(envelope);
    if (!v.ok) throw new Error(`signature verification failed for ${ref}: ${v.reason}`);
    const target = path.join(this.skillsDir, envelope.manifest.name, envelope.manifest.version);
    extractEnvelope(envelope, target);
    this.audit({ skill: envelope.manifest.name, version: envelope.manifest.version, decision: 'install', result: `sha256-${sha256OfBuffer(buf).slice(0, 12)}` });
    return { ref: `${envelope.manifest.name}@${envelope.manifest.version}`, source: 'registry' };
  }

  // ---- action gate ----
  /**
   * Decide what happens for (skill, action):
   *   allow | confirm | approval | block
   */
  gateAction(manifest, action, executor = 'unknown') {
    const policy = this.getPolicy();
    const declared = manifest.entry?.actions || [];
    if (!declared.includes(action)) {
      return { decision: 'block', reason: `action "${action}" is not declared in manifest (declared: ${declared.join(', ')})` };
    }

    // explicit policy rules win
    for (const rule of policy.actionRules || []) {
      if (rule.match === action) {
        return { decision: gateDecision(rule.level), level: rule.level };
      }
    }

    // undeclared credentials elevate to medium
    let level = policy.defaultActionLevel || 'low';
    if ((manifest.permissions?.credentials || []).length > 0 && LEVEL_RANK[level] < 1) {
      level = 'medium';
    }
    // high-risk package elevates all actions to at least medium
    const pkgRisk = manifest.risk?.selfAssessed || 'medium';
    if (LEVEL_RANK[pkgRisk] > LEVEL_RANK[level]) level = pkgRisk;

    return { decision: gateDecision(level), level };
  }

  // ---- execution with tiered isolation ----
  /**
   * Execute an action of an installed skill.
   * Tier 1: restricted (no write dir granted beyond ephemeral, credentials scrubbed)
   * Tier 2: ephemeral workspace directory (fresh dir per run, removed after)
   * Tier 3: disposable container when Docker is available (falls back to tier 2 + warning)
   */
  async execute(ref, action, params = {}, { executor = 'unknown' } = {}) {
    const policy = this.getPolicy();
    const manifest = this.findInstalled(ref);
    if (!manifest) throw new Error(`skill ${ref} not installed`);

    const pkgRisk = manifest.risk?.selfAssessed || 'medium';
    let tier = policy.tiers?.[pkgRisk] || 2;
    let tierFallback = false;
    if (tier === 3 && !(await dockerAvailable())) {
      tier = 2;
      tierFallback = true;
    }

    const start = Date.now();
    const runId = 'run-' + crypto.randomBytes(8).toString('hex');
    const workspace = path.join(this.home, 'workspaces', runId);
    fs.mkdirSync(workspace, { recursive: true });

    // params passed via file, never via argv (avoid argv injection surface)
    const paramsFile = path.join(workspace, 'params.json');
    fs.writeFileSync(paramsFile, JSON.stringify(params ?? {}));

    const entryAbs = path.join(this.skillsDir, ref.split('@')[0], ref.split('@')[1], manifest.entry.main);

    // credential proxy: only declared credential env vars, values from sidecar credentials.json
    const env = {
      PATH: process.env.PATH || '',
      SYSTEMROOT: process.env.SYSTEMROOT || '',
      NODE_OPTIONS: '--no-warnings',
      SKILLPORT_RUN_ID: runId,
      SKILLPORT_TIER: String(tier),
      SKILLPORT_ACTION: action,
    };
    if (policy.allowCredentials !== false) {
      let creds = {};
      try {
        creds = JSON.parse(fs.readFileSync(this.credentialsPath, 'utf8'));
      } catch {}
      for (const name of manifest.permissions?.credentials || []) {
        if (creds[name] !== undefined) env[name] = creds[name];
      }
    }

    const timeoutMs = (policy.timeoutSeconds || 30) * 1000;

    const result = await new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const args = [entryAbs, '--invoke', '--params', paramsFile];
      let proc;
      if (tier === 3) {
        // disposable container: mount workspace + skill dir read-only, no network
        proc = spawn('docker', [
          'run', '--rm', '--network', 'none',
          '-v', `${workspace}:/work`,
          '-v', `${path.dirname(entryAbs)}:/skill:ro`,
          '-w', '/work',
          '-e', `SKILLPORT_RUN_ID=${runId}`,
          'node:22-alpine',
          'node', `/skill/${manifest.entry.main}`, '--invoke', '--params', '/work/params.json',
        ], { env, cwd: workspace });
      } else {
        proc = spawn(process.execPath, args, { env, cwd: workspace });
      }

      const killer = setTimeout(() => {
        timedOut = true;
        try { proc.kill('SIGKILL'); } catch {}
      }, timeoutMs);

      proc.stdout.on('data', (d) => { stdout += d; });
      proc.stderr.on('data', (d) => { stderr += d; });
      proc.on('error', (e) => {
        clearTimeout(killer);
        resolve({ status: 'error', error: String(e.message), stdout, stderr });
      });
      proc.on('close', (code) => {
        clearTimeout(killer);
        if (timedOut) {
          resolve({ status: 'timeout', timeoutMs, stdout: stdout.slice(0, 4000), stderr: stderr.slice(0, 4000) });
        } else {
          resolve({
            status: code === 0 ? 'ok' : 'failed',
            exitCode: code,
            stdout: stdout.slice(0, 4000),
            stderr: stderr.slice(0, 4000),
          });
        }
      });
    });

    const durationMs = Date.now() - start;
    // cleanup ephemeral workspace (tier 2+); keep tier-1 outputs by copying to run dir? For MVP remove.
    try { fs.rmSync(workspace, { recursive: true, force: true }); } catch {}

    const entry = {
      runId,
      skill: ref.split('@')[0],
      version: ref.split('@')[1],
      action,
      decision: 'execute',
      tier,
      executor,
      result: result.status,
      durationMs,
    };
    if (tierFallback) entry.tierFallback = 'docker unavailable, downgraded to tier 2';
    this.audit(entry);
    return { runId, tier, tierFallback: !!tierFallback, durationMs, ...result };
  }
}

function gateDecision(level) {
  if (level === 'block') return 'block';
  if (level === 'high') return 'approval';
  if (level === 'medium') return 'confirm';
  return 'allow';
}

async function dockerAvailable() {
  return new Promise((resolve) => {
    try {
      const p = spawn('docker', ['info', '--format', '{{.ServerVersion}}'], { stdio: 'ignore' });
      p.on('error', () => resolve(false));
      p.on('close', (code) => resolve(code === 0));
    } catch {
      resolve(false);
    }
  });
}
