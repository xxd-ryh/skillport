import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(__dirname, '..', 'bin', 'skillport.js');

function runCli(args, opts = {}) {
  return execFileSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    env: { ...process.env, SKILLPORT_HOME: opts.skillportHome || os.tmpdir() },
    cwd: opts.cwd || os.tmpdir(),
  });
}

test('cli: keygen -> init -> validate -> audit -> pack -> local install -> list -> rollback', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spcli-home-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'spcli-work-'));
  const env = { skillportHome: home, cwd: work };

  const keyOut = runCli(['keygen', '--out', path.join(home, 'key.json')], env);
  assert.match(keyOut, /keyId: sp1-/);

  runCli(['init', 'my-tool'], env);
  const skillDir = path.join(work, 'my-tool');
  assert.ok(fs.existsSync(path.join(skillDir, 'skill.manifest.json')));

  const v = runCli(['validate', skillDir], env);
  assert.match(v, /manifest OK: my-tool@0.1.0/);

  const a = runCli(['audit', skillDir], env);
  assert.match(a, /effective risk level: low/);

  const p = runCli(['pack', skillDir, '--key', path.join(home, 'key.json'), '--out', path.join(work, 'dist')], env);
  assert.match(p, /integrity: sha256-/);
  const packPath = path.join(work, 'dist', 'my-tool-0.1.0.skill');
  assert.ok(fs.existsSync(packPath));

  // local install (no registry)
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'spcli-proj-'));
  runCli(['install', packPath, '--dir', proj], env);
  assert.ok(fs.existsSync(path.join(proj, 'skills', 'my-tool', '0.1.0', 'index.js')));
  assert.ok(fs.existsSync(path.join(proj, 'skill.lock.json')));
  const lock = JSON.parse(fs.readFileSync(path.join(proj, 'skill.lock.json'), 'utf8'));
  assert.ok(lock.packages['my-tool@0.1.0']);
  assert.match(lock.packages['my-tool@0.1.0'].integrity, /^[0-9a-f]{64}$/);
  const lock1 = fs.readFileSync(path.join(proj, 'skill.lock.json'), 'utf8');

  const list = runCli(['list', '--dir', proj], env);
  assert.match(list, /my-tool@0.1.0  risk=low  installed/);

  // install something else, then rollback restores first lock state
  runCli(['init', 'other-tool'], env);
  runCli(['pack', path.join(work, 'other-tool'), '--key', path.join(home, 'key.json'), '--out', path.join(work, 'dist')], env);
  runCli(['install', path.join(work, 'dist', 'other-tool-0.1.0.skill'), '--dir', proj], env);
  const lock2 = fs.readFileSync(path.join(proj, 'skill.lock.json'), 'utf8');
  assert.notEqual(lock1, lock2);

  const rb = runCli(['rollback', '--dir', proj], env);
  assert.match(rb, /rolled back to lockfile snapshot/);
  const lockAfter = JSON.parse(fs.readFileSync(path.join(proj, 'skill.lock.json'), 'utf8'));
  assert.deepEqual(Object.keys(lockAfter.packages), ['my-tool@0.1.0']);
  assert.ok(!fs.existsSync(path.join(proj, 'skills', 'other-tool')));
});

test('cli: validate fails on bad manifest with clear error', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'spcli-bad-'));
  fs.mkdirSync(path.join(work, 'broken'));
  fs.writeFileSync(path.join(work, 'broken', 'skill.manifest.json'), JSON.stringify({ manifestVersion: '0.1', name: 'X!', version: 'nope' }));
  let failed = false;
  try {
    runCli(['validate', path.join(work, 'broken')], { cwd: work });
  } catch (e) {
    failed = true;
    assert.match(String(e.stderr), /name must match/);
    assert.match(String(e.stderr), /version must be strict semver/);
  }
  assert.ok(failed);
});
