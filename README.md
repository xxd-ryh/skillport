# SkillPort

**Neutral skill distribution & trusted execution runtime for AI Agents.**

Like npm, but purpose-built for Agent Skills: package registry, supply-chain
governance, policy-enforced runtime, audit & approval workflow.

> We are **NOT building an Agent framework**. No orchestration, no model layer.
> SkillPort is the neutral layer between "someone wrote a useful skill" and
> "an agent can run it — verifiably, safely, and with an audit trail".

[![CI](https://github.com/xxd-ryh/skillport/actions/workflows/ci.yml/badge.svg)](./.github/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-green.svg)](./package.json)

## Why

Agent Skills carry risks generic package managers don't govern: credential
leakage, file mutation, arbitrary network calls, prompt injection.
npm/PyPI have no native Agent-risk model. Enterprises need private
namespaces, review gates, RBAC and audit exports. SkillPort provides:

- **Standardized `.skill` package format + manifest spec (v0.1)** — signed, content-addressed, deterministic
- **Private-first registry** — namespaces, semantic versioning, immutable versions, signature verification
- **Supply-chain security** — static risk scanning → risk admission → manual review queue for high-risk packages
- **Deterministic installation** — dependency resolution + `skill.lock.json` (byte-identical re-installs)
- **Trusted execution runtime (sidecar)** — 3-tier isolation, action risk gate (allow / confirm / approval / block), credential proxy, hard timeouts
- **Full audit trail** — registry + runtime, CSV export for compliance
- **Host-agnostic adapter layer** — any agent runtime integrates over plain HTTP

## Architecture

```
┌─────────────┐        ┌─────────────────────────────────────┐
│ Agent Host  │ <────> │ Skill Runtime Sidecar (HTTP)        │
└─────────────┘        │  gate → tier → run → audit          │
                       └───────────┬─────────────────────────┘
┌─────────────┐        ┌───────────▼────────────┐
│ skill CLI   │ <────> │ Skill Registry Backend │
└─────────────┘        └───────────┬────────────┘
                       ┌───────────▼────────────┐
                       │ Review queue / Policy  │
                       └────────────────────────┘
```

## Quick start

```bash
npm install
npm test
```

**Author & publish a skill:**

```bash
skillport keygen
skillport init my-agent-tool
cd my-agent-tool
skillport validate          # manifest check
skillport audit             # local risk scan
skillport pack              # signed dist/my-agent-tool-0.1.0.skill
skillport publish --namespace team-a
```

**Install & run (through the trusted runtime):**

```bash
skillport install my-agent-tool@1.0.0 --namespace team-a   # writes skill.lock.json

# any agent host, via HTTP:
curl -X POST http://localhost:7420/api/v1/execute \
  -H 'Content-Type: application/json' \
  -d '{"skill":"my-agent-tool@1.0.0","action":"run","params":{}}'
```

**Decision envelope the host receives:**

| Status | Meaning |
|---|---|
| `executed` | ran in isolation tier N; stdout/tier/duration in response |
| `confirmation_required` | medium-risk gate → user confirms, then `POST /api/v1/confirm/:id` |
| `approval_required` | high-risk gate → approver signs off |
| blocked (`403`) | undeclared action or policy violation — nothing ran |

## Self-host (single instance, pilot-ready)

```bash
docker compose up -d        # registry :7410 + sidecar :7420
# or bare Node: see docs/admin-ops-manual.md
```

First registry start bootstraps an admin token to `data/admin-token.txt`.

## Docs

| Doc | Content |
|---|---|
| [manifest-v0.1-spec.md](docs/manifest-v0.1-spec.md) | Manifest schema & `.skill` package format |
| [cli-reference.md](docs/cli-reference.md) | `skillport` CLI |
| [runtime-policy.md](docs/runtime-policy.md) | Isolation tiers, action gate, credential proxy |
| [host-integration-guide.md](docs/host-integration-guide.md) | Build a host adapter (SDK or plain HTTP) |
| [admin-ops-manual.md](docs/admin-ops-manual.md) | Self-host deployment, policy, review, audit export |
| [security-boundary.md](docs/security-boundary.md) | Threat model: what is and is NOT defended |

## Monorepo layout

```
packages/
  core/       manifest validation, semver, scanner, pack format, ed25519 signing, lockfile
  cli/        skillport CLI (init/validate/audit/pack/publish/install/view/list/rollback)
  registry/   private registry: namespaces, admission scan, review queue, audit CSV
  sidecar/    trusted runtime: 3-tier isolation, action gate, approvals, audit
  host-sdk/   thin client + demo host adapter
examples/     hello-skill (minimal skill), demo-host.js
```

## MVP scope vs. non-goals

✅ Included: CLI, private registry, lockfile, static scanner, review queue,
tiered runtime, audit export, host adapters, single-instance self-host.

❌ Explicitly out of scope for MVP: public marketplace & ranking, monetization,
ecosystem crawlers, kernel-level sandbox, LLM-based risk analysis, agent task
orchestration, model invocation, SSO/SIEM integration.

## Roadmap

- **Phase 1 — MVP** (this release): end-to-end private skill workflow
- **Phase 2 — Post-MVP**: more host adapters, better risk rules, SSO, audit webhook, SIEM
- **Phase 3 — Long-term**: cross-standard IR layer (MCP ↔ Skill), supply-chain
  vulnerability propagation analysis, trust scoring & verified publishers

## Security notice

This platform improves the trust boundary for Agent Skill execution but cannot
guarantee absolute safety. Static scanning has false positives/negatives;
isolation tiers 1–2 are defense-in-depth, not a security boundary. Always
review high-risk third-party skills manually. See
[docs/security-boundary.md](docs/security-boundary.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). CI runs the full test suite
(`npm test`) on every PR — 16 tests across core/CLI/registry/sidecar/host-sdk.

## License

[Apache-2.0](./LICENSE)

---

## 中文简介

SkillPort 是面向 AI Agent 的**中立 Skill 分发与可信执行运行时**——定位类似
"Agent Skills 的 npm"：标准化 `.skill` 包格式与签名体系、私有 Registry（版本
不可变 + 风险准入扫描 + 人工复核队列）、确定性安装（lockfile）、三级隔离
运行时（受限 / 临时工作区 / 一次性容器）与动作风险闸口（放行 / 确认 / 审批
/ 阻断），并输出全量审计日志（可导出 CSV 用于合规）。宿主通过纯 HTTP 或
Host SDK 接入，不做 Agent 编排、不绑定任何模型层。适用于企业私有化试点
部署，详见上方文档。
