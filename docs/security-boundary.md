# Security Boundary — Assumptions and Limitations

SkillPort improves the trust boundary for Agent Skill distribution and
execution. **It cannot guarantee absolute safety.** This document states the
honest limits, so teams can make informed deployment decisions.

## What the MVP defends against

| Threat | Control |
|---|---|
| Tampered package in transit or at rest | ed25519 signature over manifest + per-file sha256; verified on pack, publish, install, sidecar load |
| Package impersonation | manifest identity must match namespace/name/version coordinates; versions immutable |
| Obvious supply-chain payloads | static scanner: hardcoded secrets, embedded private keys, remote-shell pipes, eval, privilege escalation, undeclared network hosts, sensitive paths, permission mismatch |
| High-risk skill entering circulation silently | admission policy: risk ≥ `reviewAt` held in review queue; not installable until approved |
| Undeclared behavior at runtime | action gate: undeclared actions blocked; medium requires confirmation; high requires approval |
| Runaway execution | per-run timeout with SIGKILL, output truncation, ephemeral workspaces destroyed after run |
| Credential leakage via packages | credentials proxied at runtime from sidecar `credentials.json`; never in packages, logs, lockfiles |
| Silent actions | full audit trail (registry + runtime), CSV export for compliance |

## What the MVP does NOT defend against

1. **Tier 1/2 isolation is process-level, not kernel-level.** A malicious skill
   running arbitrary code can attempt to escape process restrictions. Only
   tier 3 (one-shot container with `--network none`) provides real isolation,
   and only when Docker is present. Falls back to tier 2 with a flagged
   `tierFallback` — treat fallback as degraded, not safe.
2. **Static scanning is shallow.** It is a regex/heuristic rule engine with
   known false-positive and false-negative rates. Obfuscated payloads,
   dynamic host construction, and logic-bomb behavior will pass. It raises the
   cost of attack; it does not stop a determined attacker.
3. **Network allowlisting is declarative.** In tiers 1–2 the sidecar does not
   intercept syscalls; a skill violating its declared network scope is a
   policy violation caught by scanner/audit, not a runtime guarantee. Tier 3
   enforces `--network none`.
4. **Approval endpoints are not authenticated in the sidecar MVP.** The
   sidecar trusts its network boundary; `X-Skillport-Approver` is for audit
   attribution. Put the sidecar behind your gateway/SSO before exposing it.
5. **No SIEM/DLP integration, no SSO** in MVP (planned post-MVP).

## Recommended production posture

- Run sidecar in tier-3-capable environment (Docker) for any third-party skill.
- Keep registry `reviewAt: high` minimum; `medium` for stricter teams.
- Put registry + sidecar behind SSO/gateway; never expose raw ports publicly.
- Manually review high-risk third-party skills before enabling in production agents.
- Export and retain audit CSVs; treat `admin-token.txt` as a credential.

## Reporting

Security issues: open a private security advisory (GitHub Security Advisories)
rather than a public issue.
