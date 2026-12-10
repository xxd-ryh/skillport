# Runtime Policy — Isolation, Permissions & Approval Rules

The sidecar is the trusted execution boundary. Every `POST /api/v1/execute`
passes through the same deterministic pipeline:

```
ensure installed → gate action → select isolation tier → run → audit
```

## 1. Action risk gate

| Decision | Trigger | HTTP semantics |
|---|---|---|
| `block` | action not declared in manifest, or matched a `block` policy rule | `403`, nothing runs |
| `approval` | action level = `high` | `202` + `confirmationId` (`apr-…`), runs only after `POST /api/v1/approve/:id` with `X-Skillport-Approver` header |
| `confirm` | action level = `medium` | `202` + `confirmationId` (`cfm-…`), runs after `POST /api/v1/confirm/:id` |
| `allow` | action level = `low` | runs immediately |

Level resolution order (first match wins):

1. Explicit `actionRules` in policy (`{ "match": "deploy", "level": "high" }`)
2. `low` default, elevated to `medium` when the manifest declares credentials
3. Package self-assessed risk ≥ `medium` elevates all actions to at least that level

## 2. Isolation tiers

Tiers are selected from the package risk level via policy:

```json
{ "tiers": { "low": 1, "medium": 2, "high": 3 } }
```

| Tier | Mechanism | Guarantees |
|---|---|---|
| 1 — restricted | fresh ephemeral workspace, scrubbed env (only declared credentials proxied), timeout + SIGKILL | process-level soft isolation |
| 2 — workspace | tier 1 + isolated ephemeral working directory, destroyed after run | same, stronger blast-radius containment |
| 3 — container | one-shot `docker run --rm --network none` with read-only skill mount | real kernel-level isolation; falls back to tier 2 with `tierFallback` flag when Docker is unavailable |

All tiers share: per-run `runId`, params delivered via file (never argv),
output truncation, hard timeout (default 30 s, configurable), audit entry with
`runId`, decision, tier, result and duration.

## 3. Credential proxy

Credentials live in `<home>/credentials.json` on the sidecar host
(format: `{ "GITHUB_TOKEN": "..." }`). Only variables named in the manifest's
`permissions.credentials` are injected into the skill process env. They are
never written into packages, params, logs or lockfiles.

## 4. Policy API

- `GET /api/v1/policy` — current policy
- `PUT /api/v1/policy` — merge patch: `tiers`, `defaultActionLevel`, `timeoutSeconds`, `actionRules`, `allowCredentials`
- `GET /api/v1/pending` — pending confirmations & approvals (persisted across restarts in `state.json`)
- `GET /api/v1/audit[?format=csv]` — audit trail

## 5. Honest limits

Tier 1/2 are **defense-in-depth process controls, not a security boundary** —
a malicious skill with arbitrary code can attempt OS-level escape from process
restrictions. Real untrusted-code isolation requires tier 3 (container) or the
planned kernel-sandbox phase. See `docs/security-boundary.md`.
