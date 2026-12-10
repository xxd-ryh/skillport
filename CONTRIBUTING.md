# Contributing to SkillPort

Thanks for your interest! The project is in MVP phase — scope is deliberately
frozen (see the MVP scope table in the README). Good first contributions:

- scanner rules (with positive + negative test samples for false-positive control)
- host adapters (thin shims, policy logic stays in the sidecar)
- docs and example skills

## Development

```bash
npm install
npm test          # full suite: core, cli, registry, sidecar, host-sdk
npm run test:core # individual packages
```

## Rules

1. Every scanner rule ships with test cases that demonstrate both detection
   and a clean-file non-match (false-positive guard).
2. Signatures/isolation changes must include adversarial test cases
   (tamper, escape attempts, timeout).
3. No new runtime dependencies without a written justification.
4. `skill.lock.json` generation must stay deterministic — no timestamps.
5. Security-relevant code paths must update `docs/security-boundary.md`.

## Commit style

Conventional commits preferred (`feat:`, `fix:`, `docs:`, `test:`).
