# Manifest Specification v0.1

Every skill package contains a `skill.manifest.json` at its root. The manifest is
the contract between the skill author, the registry and the runtime.

## Full example

```json
{
  "manifestVersion": "0.1",
  "name": "my-agent-tool",
  "version": "1.0.0",
  "description": "Fetches repo status and summarizes open alerts.",
  "author": { "name": "alice", "email": "alice@example.com" },
  "license": "Apache-2.0",
  "hosts": ["generic-http", "codeflow-agent"],
  "entry": {
    "runtime": "node",
    "main": "index.js",
    "actions": ["get-status", "summarize"]
  },
  "permissions": {
    "filesystem": { "read": ["./"], "write": ["./out"] },
    "network": { "allow": ["api.github.com"] },
    "credentials": ["GITHUB_TOKEN"],
    "commands": ["git"]
  },
  "risk": { "selfAssessed": "medium" },
  "dependencies": {
    "format-tools": "^1.2.0"
  }
}
```

## Field reference

| Field | Required | Rules |
|---|---|---|
| `manifestVersion` | yes | must be `"0.1"` |
| `name` | yes | lowercase, `^[a-z0-9][a-z0-9._-]{1,63}$` |
| `version` | yes | strict semver `x.y.z` |
| `description` | yes | non-empty string |
| `author` | yes | object with non-empty `name` |
| `license` | yes | SPDX identifier recommended |
| `hosts` | no | compatible host identifiers |
| `entry.runtime` | yes | `"node"` (MVP supports node only) |
| `entry.main` | yes | relative `.js` path, no `..`, no absolute paths |
| `entry.actions` | yes | 1–N action names, `^[a-z][a-z0-9_-]{0,63}$`, unique |
| `permissions.filesystem.read/write` | no | relative paths, no `..` |
| `permissions.network.allow` | no | hostnames the skill may contact |
| `permissions.credentials` | no | env var names the skill needs (proxied, never persisted) |
| `permissions.commands` | no | executables the skill may spawn |
| `risk.selfAssessed` | no | `low` / `medium` / `high` (default `medium`) |
| `dependencies` | no | map of skill name -> version range (`x.y.z`, `^x.y.z`, `~x.y.z`, `*`) |

## Signature block

`skill pack` adds a `signature` object (it is not authored by hand):

```json
"signature": {
  "algorithm": "ed25519",
  "publicKey": "<base64 DER spki>",
  "keyId": "sp1-<16 hex of sha256(publicKey)>",
  "value": "<base64 signature>"
}
```

The signature covers the canonical (key-sorted) JSON of
`{ manifest (signature-stripped), fileHashes: { path: sha256 } }`.
Registry and runtime reject any package whose signature or file hashes do not verify.

## Package format (`.skill`)

A `.skill` file is gzip-compressed canonical JSON:

```json
{
  "format": "skillport.skill",
  "formatVersion": 1,
  "manifest": { "...": "..." },
  "files": { "index.js": { "content": "<base64>", "sha256": "<hex>" } }
}
```

Deterministic by construction: same directory + same key → byte-identical archive.
