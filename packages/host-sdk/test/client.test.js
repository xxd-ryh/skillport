import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildEnvelope, signEnvelope, serializeEnvelope, generateKeyPair, parseEnvelope, extractEnvelope } from '@skillport/core';
import { createSidecar } from '@skillport/sidecar';
import { SkillPortClient } from '../src/client.js';

test('host-sdk: execute, block, confirmation auto-confirm policy', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sphs-'));
  const { app, server } = { ...createSidecar({ home }) };
  const httpServer = app.listen(0);
  await new Promise((r) => httpServer.on('listening', r));
  const base = `http://127.0.0.1:${httpServer.address().port}`;

  // install a credential-declaring skill (medium gate) and a plain skill
  const install = (name, manifest, indexJs) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sphs-skill-'));
    fs.writeFileSync(path.join(dir, 'skill.manifest.json'), JSON.stringify(manifest));
    fs.writeFileSync(path.join(dir, 'index.js'), indexJs);
    const kp = generateKeyPair();
    const envelope = buildEnvelope(dir);
    signEnvelope(envelope, kp);
    extractEnvelope(parseEnvelope(serializeEnvelope(envelope)), path.join(home, 'skills', name, manifest.version));
  };

  const mk = (name, opts = {}) => ({
    manifestVersion: '0.1',
    name,
    version: '1.0.0',
    description: `test ${name}`,
    author: { name: 'a' },
    license: 'MIT',
    entry: { runtime: 'node', main: 'index.js', actions: opts.actions || ['run'] },
    permissions: { filesystem: { read: ['./'], write: [] }, network: { allow: [] }, credentials: opts.credentials || [], commands: [] },
    risk: { selfAssessed: opts.risk || 'low' },
    dependencies: {},
  });

  const tail = (fn) => `
import fs from 'node:fs';
if (process.argv.includes('--invoke')) {
  const params = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--params') + 1], 'utf8'));
  ${fn}({ params }).then((r) => { process.stdout.write(JSON.stringify(r ?? {})); process.exit(0); }, (e) => { process.stderr.write(String(e)); process.exit(1); });
}`;

  install('plain', mk('plain'), "export async function run({ params }) { return { echo: params }; }\n" + tail('run'));
  install('gated', mk('gated', { credentials: ['X_TOKEN'] }), "export async function run() { return { ok: 1 }; }\n" + tail('run'));

  const client = new SkillPortClient({ sidecarUrl: base, executor: 'test-host' });
  const health = await client.health();
  assert.equal(health.ok, true);

  const ok = await client.execute('plain@1.0.0', 'run', { q: 1 });
  assert.equal(ok.status, 'executed');
  assert.deepEqual(JSON.parse(ok.stdout), { echo: { q: 1 } });

  const blocked = await client.execute('plain@1.0.0', 'undeclared-action');
  assert.equal(blocked.gate.decision, 'block');

  // mode 'never' -> caller gets confirmation_required back
  const gated = await client.execute('gated@1.0.0', 'run');
  assert.equal(gated.status, 'confirmation_required');

  // mode 'always' -> auto-confirm
  const autoClient = new SkillPortClient({ sidecarUrl: base, executor: 'test-host', confirmationPolicy: { mode: 'always' } });
  const auto = await autoClient.execute('gated@1.0.0', 'run');
  assert.equal(auto.status, 'executed', JSON.stringify(auto));

  httpServer.close();
  server?.close?.();
});
