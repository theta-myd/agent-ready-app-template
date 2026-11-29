import { awsSources } from './aws.js';
import { main } from './entry.js';
import type { Handler } from './server.js';

// Keep module specifier dynamic so `Bun.build` does not inline `./build/handler.js` into `index.js`.
const handlerModule = './build/handler.js';

main({
	env: process.env,
	sources: awsSources(),
	importHandler: async () => ((await import(handlerModule)) as { handler: Handler }).handler,
	exit: (code) => process.exit(code)
});
