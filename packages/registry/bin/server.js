#!/usr/bin/env node
import { createApp } from '../src/server.js';

const port = Number(process.env.PORT || 7410);
const dataDir = process.env.SKILLPORT_DATA || './data';

const { app, adminToken } = createApp({ dataDir });
app.listen(port, () => {
  console.log(`skillport-registry listening on http://localhost:${port}`);
  console.log(`data dir: ${dataDir}`);
  if (adminToken) {
    console.log(`bootstrapped initial admin token -> ${adminToken.secretFile}`);
    console.log('store this token securely; it is not shown again');
  }
});
