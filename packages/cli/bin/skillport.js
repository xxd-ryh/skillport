#!/usr/bin/env node
import { run } from '../src/index.js';

run(process.argv.slice(2)).catch((err) => {
  if (err && err.code) {
    console.error(`error [${err.code}]: ${err.message}`);
    if (err.details?.errors) for (const e of err.details.errors) console.error(`  - ${e}`);
  } else {
    console.error(err?.stack || String(err));
  }
  process.exit(1);
});
