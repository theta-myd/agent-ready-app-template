// Emit stack and resource prefixes from lib/config.ts for GitHub Actions and local deploy scripts.
// Usage: bun scripts/env-names.ts <dev|prod> >> "$GITHUB_ENV"
import { configs, EDGE_REGION } from '../lib/config.ts';

const envName = process.argv[2] ?? '';
const config = configs[envName as keyof typeof configs];
if (!config) {
  console.error(`usage: bun scripts/env-names.ts <${Object.keys(configs).join('|')}> (got ${envName || 'nothing'})`);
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
