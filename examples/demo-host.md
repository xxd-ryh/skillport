# host-sdk demo adapter

Shows how any AI agent host integrates SkillPort in ~20 lines:
the agent decides *what* to do; SkillPort decides *whether/how* it is allowed to run.

Prerequisites (see docs/admin-ops-manual.md):

```bash
# terminal 1: registry
node packages/registry/bin/server.js
# terminal 2: sidecar (points at registry for auto-install)
SKILLPORT_REGISTRY_URL=http://localhost:7410 node packages/sidecar/bin/server.js
```

```bash
node examples/demo-host.js greeter@1.0.0 greet '{"name":"skillport"}'
```

The demo prints the decision envelope (`executed` / `confirmation_required` /
`approval_required` / blocked) — exactly what a real host would surface to its user.
