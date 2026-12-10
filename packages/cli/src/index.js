import { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import {
  generateKeyPair,
  validateManifest,
  scanFiles,
  findingsToReport,
  buildEnvelope,
  signEnvelope,
  writePack,
  readPack,
  parseEnvelope,
  verifyEnvelope,
  sha256OfBuffer,
  readLockfile,
  SkillportError,
  CODES,
} from '@skillport/core';
import { SKILLPORT_DIR, loadConfig, saveConfig, keysDir, loadKey } from './config.js';
import { RegistryClient } from './registry.js';
import { installWithDeps, installSkill, rollback, pruneUnlocked, skillsDir } from './installer.js';

const INIT_MANIFEST = (name) => JSON.stringify(
  {
    manifestVersion: '0.1',
    name,
    version: '0.1.0',
    description: `Skill ${name}`,
    author: { name: 'your-name' },
    license: 'Apache-2.0',
    entry: { runtime: 'node', main: 'index.js', actions: ['run'] },
    permissions: {
      filesystem: { read: ['./'], write: ['./out'] },
      network: { allow: [] },
      credentials: [],
      commands: [],
    },
    risk: { selfAssessed: 'low' },
    dependencies: {},
  },
  null,
  2
) + '\n';

const INIT_INDEX = `// Skill entry — executed by the SkillPort runtime sidecar.
// Params arrive as JSON on argv[2] (--params <file>), see docs/host-integration-guide.md.
import fs from 'node:fs';

const paramsPath = process.argv.includes('--params')
  ? process.argv[process.argv.indexOf('--params') + 1]
  : null;
const params = paramsPath ? JSON.parse(fs.readFileSync(paramsPath, 'utf8')) : {};

export async function run({ params }) {
  return { message: \`hello from \${params.name || 'skill'}\` };
}

// CLI-style entry used by the sidecar process runner:
if (process.argv.includes('--invoke')) {
  run({ params }).then(
    (result) => {
      process.stdout.write(JSON.stringify(result));
      process.exit(0);
    },
    (err) => {
      process.stderr.write(String(err?.stack || err));
      process.exit(1);
    }
  );
}
`;

export function buildProgram() {
  const program = new Command();
  program.name('skillport').description('Neutral skill distribution & trusted execution runtime for AI agents.').version('0.1.0');

  program
    .command('keygen')
    .description('Generate an ed25519 signing keypair for publishing')
    .option('--out <path>', 'output key file', path.join(keysDir(), 'default.json'))
    .action((opts) => {
      const kp = generateKeyPair();
      fs.mkdirSync(path.dirname(opts.out), { recursive: true });
      fs.writeFileSync(opts.out, JSON.stringify(kp, null, 2) + '\n');
      console.log(`keypair written to ${opts.out}`);
      console.log(`keyId: ${kp.keyId}`);
    });

  program
    .command('init')
    .description('Scaffold a new skill package')
    .argument('<name>')
    .option('--dir <path>', 'target parent directory', '.')
    .action((name, opts) => {
      const target = path.join(opts.dir, name);
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'skill.manifest.json'), INIT_MANIFEST(name));
      fs.writeFileSync(path.join(target, 'index.js'), INIT_INDEX);
      fs.writeFileSync(path.join(target, 'README.md'), `# ${name}\n\nA SkillPort skill. See docs/manifest-v0.1-spec.md.\n`);
      console.log(`scaffolded skill at ${target}`);
    });

  program
    .command('validate')
    .description('Validate skill.manifest.json structure')
    .argument('[dir]', 'skill directory', '.')
    .action((dir) => {
      const p = path.join(dir, 'skill.manifest.json');
      if (!fs.existsSync(p)) throw new SkillportError(CODES.MANIFEST_MISSING, `${p} not found`);
      const obj = JSON.parse(fs.readFileSync(p, 'utf8'));
      const r = validateManifest(obj);
      if (!r.ok) {
        for (const e of r.errors) console.error(`error: ${e}`);
        throw new SkillportError(CODES.MANIFEST_INVALID, 'manifest invalid');
      }
      console.log(`manifest OK: ${r.manifest.name}@${r.manifest.version} (risk: ${r.manifest.risk.selfAssessed})`);
    });

  program
    .command('audit')
    .description('Run static risk scan on a skill directory (exit 1 when high risk)')
    .argument('[dir]', 'skill directory', '.')
    .action((dir) => {
      const p = path.join(dir, 'skill.manifest.json');
      if (!fs.existsSync(p)) throw new SkillportError(CODES.MANIFEST_MISSING, `${p} not found`);
      const manifest = validateManifest(JSON.parse(fs.readFileSync(p, 'utf8'))).manifest;
      const files = {};
      collectFiles(dir, '', files);
      const { level, findings } = scanFiles(manifest, files);
      console.log(findingsToReport(manifest.name, { level, findings }));
      if (level === 'high') process.exitCode = 1;
    });

  program
    .command('pack')
    .description('Pack a skill directory into a signed .skill package')
    .argument('[dir]', 'skill directory', '.')
    .option('--key <path>', 'signing key file (JSON from keygen)')
    .option('--out <dir>', 'output directory', 'dist')
    .action((dir, opts) => {
      const envelope = buildEnvelope(dir);
      const key = loadKey(opts.key);
      signEnvelope(envelope, key);
      const out = path.join(opts.out, `${envelope.manifest.name}-${envelope.manifest.version}.skill`);
      writePack(envelope, out);
      const buf = fs.readFileSync(out);
      console.log(`packed: ${out}`);
      console.log(`integrity: sha256-${sha256OfBuffer(buf)}`);
      console.log(`signed by: ${key.keyId}`);
    });

  program
    .command('publish')
    .description('Publish a .skill package to the registry')
    .argument('<pack>', 'path to .skill file')
    .option('--namespace <ns>', 'target namespace', 'default')
    .action(async (packPath, opts) => {
      const buf = fs.readFileSync(packPath);
      const envelope = parseEnvelope(buf);
      const v = verifyEnvelope(envelope);
      if (!v.ok) throw new SkillportError(CODES.SIGNATURE_INVALID, `refusing to publish: ${v.reason}`);
      const client = new RegistryClient();
      const res = await client.publish(opts.namespace, envelope.manifest.name, envelope.manifest.version, buf);
      console.log(`published: ${opts.namespace}/${envelope.manifest.name}@${envelope.manifest.version}`);
      console.log(`status: ${res.status}`);
      if (res.status === 'pending_review') {
        console.log('high-risk package: held for manual review before it becomes installable');
      }
      if (res.scan?.findings?.length) {
        console.log(`scanner findings: ${res.scan.findings.length}`);
        for (const f of res.scan.findings.slice(0, 10)) {
          console.log(`  [${f.level}] ${f.ruleId} ${f.path}:${f.line} ${f.message}`);
        }
      }
    });

  program
    .command('install')
    .description('Install a skill (name@version, or path/to/pkg.skill) into ./skills with lockfile')
    .argument('<spec>')
    .option('--namespace <ns>', 'registry namespace', 'default')
    .option('--dir <path>', 'project directory', '.')
    .action(async (spec, opts) => {
      const { lock, installed } = await installWithDeps(opts.dir, spec, { namespace: opts.namespace });
      for (const inst of installed) {
        console.log(`installed: ${inst.name}@${inst.version} (${inst.source})`);
      }
      console.log(`lockfile updated: ${path.join(opts.dir, 'skill.lock.json')}`);
    });

  program
    .command('view')
    .description('Show skill metadata (local installed dir or registry name@version)')
    .argument('<spec>')
    .option('--namespace <ns>', 'registry namespace', 'default')
    .action(async (spec, opts) => {
      if (fs.existsSync(spec) && fs.statSync(spec).isDirectory()) {
        const m = validateManifest(JSON.parse(fs.readFileSync(path.join(spec, 'skill.manifest.json'), 'utf8'))).manifest;
        console.log(JSON.stringify(m, null, 2));
        return;
      }
      const [name, version] = String(spec).split('@');
      const client = new RegistryClient();
      const meta = await client.metadata(opts.namespace, name);
      const out = version ? { ...meta, versions: { [version]: meta.versions[version] } } : meta;
      console.log(JSON.stringify(out, null, 2));
    });

  program
    .command('list')
    .description('List skills installed in this project')
    .option('--dir <path>', 'project directory', '.')
    .action((opts) => {
      const lock = readLockfile(opts.dir);
      if (!lock) {
        console.log('no lockfile (nothing installed)');
        return;
      }
      const root = skillsDir(opts.dir);
      for (const [key, meta] of Object.entries(lock.packages)) {
        const present = fs.existsSync(path.join(root, ...key.split('@')));
        console.log(`${key}  risk=${meta.risk}  ${present ? 'installed' : 'MISSING'}  sha256:${(meta.integrity || '').slice(0, 12)}…`);
      }
    });

  program
    .command('rollback')
    .description('Roll back installed skills to the previous lockfile state')
    .option('--dir <path>', 'project directory', '.')
    .action((opts) => {
      const { lock, from } = rollback(opts.dir);
      const removed = pruneUnlocked(opts.dir, lock);
      console.log(`rolled back to lockfile snapshot ${from}`);
      if (removed.length) console.log(`pruned: ${removed.join(', ')}`);
    });

  const config = program.command('config').description('Manage CLI configuration');
  config
    .command('set')
    .argument('<key>')
    .argument('<value>')
    .action((k, v) => {
      saveConfig({ [k]: v });
      console.log(`${k} = ${v}`);
    });
  config
    .command('get')
    .argument('<key>')
    .action((k) => {
      console.log(loadConfig()[k] ?? '(unset)');
    });
  config
    .command('list')
    .action(() => {
      console.log(`config file: ${path.join(SKILLPORT_DIR, 'config.json')}`);
      console.log(JSON.stringify(loadConfig(), null, 2));
    });

  return program;
}

function collectFiles(dir, rel, out) {
  for (const name of fs.readdirSync(dir)) {
    if (['.git', 'node_modules', '.skillport', 'dist'].includes(name)) continue;
    const abs = path.join(dir, name);
    const relPath = rel ? `${rel}/${name}` : name;
    if (fs.statSync(abs).isDirectory()) collectFiles(abs, relPath, out);
    else out[relPath] = fs.readFileSync(abs, 'utf8');
  }
}

export async function run(argv) {
  await buildProgram().parseAsync(argv, { from: 'user' });
}
