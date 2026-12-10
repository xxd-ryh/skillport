#!/usr/bin/env node
import { createSidecar } from '../src/server.js';
import path from 'node:path';
import os from 'node:os';

const port = Number(process.env.PORT || 7420);
const home = process.env.SKILLPORT_SIDECAR_HOME || path.join(os.homedir(), '.skillport-sidecar');

const { app } = createSidecar({
  home,
  registryUrl: process.env.SKILLPORT_REGISTRY_URL || null,
  registryToken: process.env.SKILLPORT_REGISTRY_TOKEN || null,
});
app.listen(port, () => {
  console.log(`skillport-sidecar listening on http://localhost:${port}`);
  console.log(`home: ${home}`);
});
