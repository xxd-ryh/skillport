# Admin & Ops Manual — Self-host Deployment

MVP target: **single-instance self-hosted deployment** for enterprise pilots.

## Option 1 — Docker Compose (recommended)

```bash
cp .env.example .env          # set SKILLPORT_ADMIN_TOKEN etc.
docker compose up -d
# registry: http://localhost:7410
# sidecar:  http://localhost:7420
```

## Option 2 — Bare Node (>=20)

```bash
# terminal 1 — registry
SKILLPORT_DATA=./data node packages/registry/bin/server.js

# terminal 2 — sidecar (auto-installs skills from the registry)
SKILLPORT_SIDECAR_HOME=./sidecar-home \
SKILLPORT_REGISTRY_URL=http://localhost:7410 \
SKILLPORT_REGISTRY_TOKEN=<token> \
node packages/sidecar/bin/server.js
```

## First-run bootstrap

On first start with an empty data dir, the registry generates an **admin
token** and writes it to `<data>/admin-token.txt`. Move it into your secret
manager and delete the file. The token authenticates as
`role: admin, namespaces: ["*"]`.

## Policy management (registry)

```bash
# view
curl -H "Authorization: Bearer $TOKEN" http://localhost:7410/api/v1/policy
# tighten: hold medium-risk packages for review too
curl -X PUT -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"reviewAt": "medium"}' http://localhost:7410/api/v1/policy
```

## Review queue (registry)

```bash
curl -H "Authorization: Bearer $TOKEN" http://localhost:7410/api/v1/reviews
curl -X POST -H "Authorization: Bearer $TOKEN" \
  http://localhost:7410/api/v1/reviews/default/pkg/1.0.0/approve   # or /reject
```

## Runtime policy (sidecar)

```bash
curl http://localhost:7420/api/v1/policy
curl -X PUT -H "Content-Type: application/json" \
  -d '{"actionRules":[{"match":"deploy","level":"high"}],"timeoutSeconds":60}' \
  http://localhost:7420/api/v1/policy
```

## Audit & compliance export

```bash
curl -H "Authorization: Bearer $TOKEN" "http://localhost:7410/api/v1/audit?format=csv" > registry-audit.csv
curl "http://localhost:7420/api/v1/audit?format=csv" > runtime-audit.csv
```

Both audit trails are append-only JSONL on disk (`audit.jsonl`), suitable for
forwarding to SIEM in later phases.

## Sidecar credentials

Write skill credentials to `<sidecar-home>/credentials.json` (never commit):

```json
{ "GITHUB_TOKEN": "ghp_…" }
```

Only credentials named in a skill's manifest are injected per-run.

## Backups

Everything is plain files: back up the registry `data/` directory and the
sidecar `home/` directory. Packages are content-addressed by integrity hash —
restores are verifiable.

## Health

- `GET :7410/api/v1/health`
- `GET :7420/api/v1/health`
