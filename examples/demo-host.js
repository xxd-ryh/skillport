#!/usr/bin/env node
/**
 * demo-host.js — example SkillPort host adapter.
 *
 * Usage:
 *   node examples/demo-host.js <skillRef> <action> '<json-params>'
 *   node examples/demo-host.js hello-skill@0.1.0 hello '{"target":"skillport"}'
 *
 * Environment:
 *   SKILLPORT_SIDECAR_URL (default http://localhost:7420)
 */
import { SkillPortClient } from '@skillport/host-sdk';

const [skillRef, action, paramsJson] = process.argv.slice(2);
if (!skillRef || !action) {
  console.error('usage: node examples/demo-host.js <skillRef> <action> [json-params]');
  process.exit(1);
}

const client = new SkillPortClient({
  sidecarUrl: process.env.SKILLPORT_SIDECAR_URL || 'http://localhost:7420',
  executor: 'demo-host',
});

const result = await client.execute(skillRef, action, paramsJson ? JSON.parse(paramsJson) : {});

switch (result.status) {
  case 'executed': {
    console.log(`✓ executed (tier ${result.tier}, ${result.durationMs}ms)`);
    console.log(result.stdout);
    break;
  }
  case 'confirmation_required':
    console.log(`⏸ confirmation required -> id: ${result.confirmationId}`);
    console.log('  in a real host: ask the user, then client.confirm(id)');
    break;
  case 'approval_required':
    console.log(`⛔ approval required -> id: ${result.confirmationId}`);
    console.log('  in a real host: route to an approver, then client.approve(id, { approver })');
    break;
  default:
    if (result.gate?.decision === 'block') {
      console.log(`✗ blocked: ${result.error}`);
    } else {
      console.log(`✗ ${result.status || 'error'}:`, JSON.stringify(result, null, 2));
    }
}
