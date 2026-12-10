# CLI Reference — `skillport`

Install: `npm install -g @skillport/cli` (or run from a repo checkout: `node packages/cli/bin/skillport.js`).

Configuration lives in `~/.skillport/config.json` (override dir with `SKILLPORT_HOME`):

```json
{ "registryUrl": "http://localhost:7410", "token": "spat-...", "sidecarUrl": "http://localhost:7420" }
```

## Commands

### `skillport keygen [--out <path>]`
Generate an ed25519 signing keypair. Default output: `~/.skillport/keys/default.json`.
The file contains `publicKey`, `privateKey` and `keyId`. **Treat the private key like a password.**

### `skillport init <name> [--dir <parent>]`
Scaffold a new skill: `skill.manifest.json`, `index.js`, `README.md`.

### `skillport validate [dir]`
Structural manifest validation. Exits non-zero with precise error locations on failure.

### `skillport audit [dir]`
Run the static risk scanner locally and print a report
(rule id, level, file:line, message). Exit code 1 when effective risk is `high`.

### `skillport pack [dir] [--key <path>] [--out <dir>]`
Build a signed `.skill` package into `dist/<name>-<version>.skill`.
Prints the sha256 integrity hash — record it in your lockfile expectations.

### `skillport publish <pack.skill> [--namespace <ns>]`
Upload to the registry. The registry re-verifies the signature, re-runs the
admission scan, and either publishes (`201`) or holds for review (`202`).

### `skillport install <spec> [--namespace <ns>] [--dir <project>]`
`<spec>` is `name@version` (registry) or a path to a local `.skill` file.
Installs into `<project>/skills/<name>/<version>`, resolves dependencies,
verifies signatures + integrity, and updates `skill.lock.json`
(previous lock is archived under `.skillport/locks/` for rollback).

### `skillport view <spec> [--namespace <ns>]`
Show manifest metadata for a local directory or registry package.

### `skillport list [--dir <project>]`
List installed skills from the lockfile, with risk level and integrity prefix.

### `skillport rollback [--dir <project>]`
Restore the previous lockfile snapshot and prune skills not in it.

### `skillport config set|get|list`
Manage CLI configuration.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | success |
| 1 | error — see `error [CODE]:` line (codes: `MANIFEST_INVALID`, `SIGNATURE_INVALID`, `DEP_CONFLICT`, `REGISTRY_ERROR`, …) |
