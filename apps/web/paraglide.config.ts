import type { CompilerOptions } from '@inlang/paraglide-js';

export const paraglideOptions = {
	project: './project.inlang',
	outdir: './src/lib/paraglide',
	strategy: ['cookie', 'preferredLanguage', 'baseLocale'],
	cookieSameSite: 'lax',
	cookieSecure: 'auto',
	outputStructure: 'message-modules',
	emitTsDeclarations: true
} satisfies CompilerOptions;
