// Prints environment stack and resource prefixes for shell scripts and GitHub Actions workflows.
// Usage: bun scripts/env-names.ts <dev|prod> [>> "$GITHUB_ENV"]
import { EDGE_REGION, type EnvName, lightConfigs } from '../lib/config.ts';

const envName = (process.argv[2] ?? '') as EnvName;
const config = lightConfigs[envName];
if (!config) {
  console.error(`usage: bun scripts/env-names.ts <${Object.keys(lightConfigs).join('|')}> (got '${envName}')`);
  process.exit(2);
}

for (const [key, value] of Object.entries({
  STACK_PREFIX: config.stackPrefix,
  PREFIX: config.prefix,
  AWS_REGION: config.region,
  EDGE_REGION,
})) {
  console.log(`${key}=${value}`);
}
