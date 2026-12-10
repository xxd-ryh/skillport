# Changelog

All notable changes to this project will be documented in this file.
Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.0] - 2026-12-10

### Added
- `.skill` package format v0.1: gzip canonical-JSON envelope, per-file sha256,
  ed25519 author signatures (deterministic packs).
- `skillport` CLI: keygen / init / validate / audit / pack / publish / install /
  view / list / rollback / config.
- Private registry: namespaces, immutable versions, signature verification,
  admission risk scanning, review queue (approve/reject), policy API,
  audit trail + CSV export, admin token bootstrap.
- Static risk scanner (MVP ruleset): hardcoded secrets, dangerous exec,
  undeclared network hosts, sensitive paths, permission mismatch.
- Runtime sidecar: 3-tier isolation (restricted / ephemeral workspace /
  disposable container), action risk gate (allow/confirm/approval/block),
  credential proxy, hard timeouts, persisted approvals, audit + CSV export.
- Host SDK (`@skillport/host-sdk`) with confirmation-policy modes + demo host.
- `skill.lock.json` deterministic lockfile with rollback history.
- Docs: manifest spec, CLI reference, runtime policy, host integration,
  admin/ops manual, security boundary.
- docker-compose single-instance deployment, GitHub Actions CI (Node 20/22 ×
  Ubuntu/Windows).
