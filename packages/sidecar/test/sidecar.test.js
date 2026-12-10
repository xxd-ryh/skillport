import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildEnvelope, signEnvelope, serializeEnvelope, generateKeyPair, parseEnvelope, extractEnvelope } from '@skillport/core';
import { createSidecar } from '../src/server.js';

function manifestFor(name, opts = {}) {
  return {
    manifestVersion: '0.1',
    name,
    version: '1.0.0',
    description: `sidecar test skill ${name}`,
    author: { name: 'alice' },
    license: 'Apache-2.0',
    entry: { runtime: 'node', main: 'index.js', actions: opts.actions || ['greet'] },
    permissions: {
      filesystem: { read: ['./'], write: [] },
      network: { allow: [] },
      credentials: opts.credentials || [],
      commands: [],
    },
    risk: { selfAssessed: opts.risk || 'low' },
    dependencies: {},
  };
}

const RUNNER_TAIL = (fn) => `
import fs from 'node:fs';
if (process.argv.includes('--invoke')) {
  const paramsPath = process.argv[process.argv.indexOf('--params') + 1];
  const params = JSON.parse(fs.readFileSync(paramsPath, 'utf8'));
  ${fn}({ params }).then(
    (r) => { process.stdout.write(JSON.stringify(r ?? {})); process.exit(0); },
    (e) => { process.stderr.write(String(e && e.message || e)); process.exit(1); }
  );
}
`;

/** Build a signed skill and install it directly into the sidecar home. */
function installSkillInto(sidecarHome, name, manifest, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spsc-'));
  fs.writeFileSync(path.join(dir, 'skill.manifest.json'), JSON.stringify(manifest));
  for (const [p, c] of Object.entries(files)) fs.writeFileSync(path.join(dir, p), c);
  const kp = generateKeyPair();
  const envelope = buildEnvelope(dir);
  signEnvelope(envelope, kp);
  const buf = serializeEnvelope(envelope);
  extractEnvelope(parseEnvelope(buf), path.join(sidecarHome, 'skills', name, manifest.version));
}

async function startSidecar() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spsc-home-'));
  const { app } = createSidecar({ home });
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  return { base: `http://127.0.0.1:${server.address().port}`, home, server };
}

test('sidecar: allow -> execute; undeclared action -> block; confirmation + approval flows; timeout', async () => {
  const { base, home, server } = await startSidecar();

  // 1. low-risk skill: allow -> executed
  installSkillInto(home, 'greeter', manifestFor('greeter'), {
    'index.js':
      "export async function greet({ params }) { return { hello: params.name || 'world' }; }\n" +
      RUNNER_TAIL('greet'),
  });

  const res1 = await (await fetch(`${base}/api/v1/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skill: 'greeter@1.0.0', action: 'greet', params: { name: 'skillport' }, executor: 'test-host' }),
  })).json();
  assert.equal(res1.status, 'executed', JSON.stringify(res1));
  assert.equal(res1.tier, 1);
  assert.deepEqual(JSON.parse(res1.stdout), { hello: 'skillport' });
  assert.ok(fs.existsSync(path.join(home, 'audit.jsonl')));

  // 2. undeclared action -> block (403)
  const res2 = await fetch(`${base}/api/v1/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skill: 'greeter@1.0.0', action: 'not-declared', params: {} }),
  });
  assert.equal(res2.status, 403);
  const res2b = await res2.json();
  assert.match(res2b.error, /not declared/);

  // 3. credentials-declared skill -> medium -> confirmation_required flow
  installSkillInto(home, 'cred-skill', manifestFor('cred-skill', { credentials: ['MY_TOKEN'], actions: ['run'] }), {
    'index.js': "export async function run() { return { ok: true }; }\n" + RUNNER_TAIL('run'),
  });
  const res3 = await fetch(`${base}/api/v1/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skill: 'cred-skill@1.0.0', action: 'run', params: {}, executor: 'test-host' }),
  });
  assert.equal(res3.status, 202);
  const res3b = await res3.json();
  assert.equal(res3b.status, 'confirmation_required');
  assert.ok(res3b.confirmationId.startsWith('cfm-'));

  const pending = await (await fetch(`${base}/api/v1/pending`)).json();
  assert.ok(pending.confirmations[res3b.confirmationId]);

  const confirmed = await (await fetch(`${base}/api/v1/confirm/${res3b.confirmationId}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
  assert.equal(confirmed.status, 'executed', JSON.stringify(confirmed));

  // 4. high-risk package -> approval_required flow
  installSkillInto(home, 'risky-skill', manifestFor('risky-skill', { risk: 'high', actions: ['run'] }), {
    'index.js': "export async function run() { return { done: 1 }; }\n" + RUNNER_TAIL('run'),
  });
  const res4 = await fetch(`${base}/api/v1/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skill: 'risky-skill@1.0.0', action: 'run', params: {}, executor: 'test-host' }),
  });
  const res4b = await res4.json();
  assert.equal(res4.status, 202);
  assert.equal(res4b.status, 'approval_required');
  assert.ok(res4b.confirmationId.startsWith('apr-'));

  // approval without approver header -> 401
  const noApprover = await fetch(`${base}/api/v1/approve/${res4b.confirmationId}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(noApprover.status, 401);

  const approved = await (await fetch(`${base}/api/v1/approve/${res4b.confirmationId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-skillport-approver': 'admin@example.com' },
    body: '{}',
  })).json();
  assert.equal(approved.status, 'executed', JSON.stringify(approved));
  assert.equal(approved.tier, 2); // high risk -> tier 2 (docker unavailable in test env)

  // 5. timeout: policy override to 1s, skill that sleeps 10s
  const polRes = await fetch(`${base}/api/v1/policy`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ timeoutSeconds: 1 }),
  });
  assert.equal((await polRes.json()).timeoutSeconds, 1);
  installSkillInto(home, 'slow-skill', manifestFor('slow-skill', { actions: ['run'] }), {
    'index.js': "export async function run() { await new Promise(r => setTimeout(r, 10000)); return {}; }\n" + RUNNER_TAIL('run'),
  });
  const res5 = await (await fetch(`${base}/api/v1/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skill: 'slow-skill@1.0.0', action: 'run', params: {}, executor: 'test-host' }),
  })).json();
  assert.equal(res5.status, 'timeout', JSON.stringify(res5));
  assert.ok(res5.durationMs < 8000);

  // 6. audit CSV
  const csv = await (await fetch(`${base}/api/v1/audit?format=csv`)).text();
  assert.match(csv, /execute/);

  server.close();
});
