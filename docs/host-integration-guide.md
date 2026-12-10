# Host Integration Guide

SkillPort is host-agnostic: any AI agent runtime that can make HTTP calls can
execute skills through the sidecar. The host owns the conversation; SkillPort
enforces distribution policy and safe execution.

## Option A — Host SDK (Node.js)

```js
import { SkillPortClient } from '@skillport/host-sdk';

const client = new SkillPortClient({
  sidecarUrl: 'http://localhost:7420',
  executor: 'my-agent',                 // recorded in audit logs
  confirmationPolicy: { mode: 'never' } // never auto-confirm medium gates
});

const result = await client.execute('hello-skill@0.1.0', 'hello', { target: 'world' });

if (result.status === 'executed') {
  console.log(result.stdout);
} else if (result.status === 'confirmation_required') {
  const ok = await askUser(`Skill ${result.skill} wants to run "${result.action}". Allow?`);
  if (ok) await client.confirm(result.confirmationId);
} else if (result.status === 'approval_required') {
  await routeToApprover(result.confirmationId); // then client.approve(id, { approver })
} else {
  console.error('blocked:', result.error);
}
```

## Option B — Plain HTTP (any language)

```http
POST /api/v1/execute
Content-Type: application/json

{ "skill": "hello-skill@0.1.0", "action": "hello", "params": {"target": "world"}, "executor": "my-agent" }
```

Responses:

| Status | Meaning |
|---|---|
| 200 `{"status":"executed", ...}` | ran; `stdout`/`exitCode`/`tier`/`durationMs` included |
| 202 `{"status":"confirmation_required","confirmationId":"cfm-…"}` | medium gate |
| 202 `{"status":"approval_required","confirmationId":"apr-…"}` | high gate |
| 403 `{"error":"action \"x\" is not declared…"}` | blocked |

Confirm: `POST /api/v1/confirm/cfm-…` (or `{"cancel": true}`).
Approve: `POST /api/v1/approve/apr-…` with header `X-Skillport-Approver: <identity>`.

## Build your own adapter

An adapter is any shim that:

1. receives an action request from the agent loop,
2. calls `POST /api/v1/execute` on the sidecar,
3. surfaces the decision envelope to its user/approver flow,
4. optionally calls `confirm` / `approve`.

Keep adapters thin — policy logic belongs to the sidecar, not the adapter.

## Registering the adapter

`manifest.hosts` is an informational compatibility list. Add your host id to
your skills' manifests so teams can filter by host support.
