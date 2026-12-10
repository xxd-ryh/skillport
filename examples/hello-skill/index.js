// hello-skill — minimal SkillPort example.
// Executed by the sidecar runner: `node index.js --invoke --params /work/params.json`
import fs from 'node:fs';

export async function hello({ params }) {
  const target = params?.target || 'world';
  return { greeting: `hello, ${target}!`, timestamp: null }; // no timestamps: deterministic output
}

// Sidecar invocation protocol
if (process.argv.includes('--invoke')) {
  const paramsPath = process.argv[process.argv.indexOf('--params') + 1];
  const params = paramsPath ? JSON.parse(fs.readFileSync(paramsPath, 'utf8')) : {};
  hello({ params }).then(
    (result) => {
      process.stdout.write(JSON.stringify(result));
      process.exit(0);
    },
    (err) => {
      process.stderr.write(String(err?.stack || err));
      process.exit(1);
    }
  );
}
