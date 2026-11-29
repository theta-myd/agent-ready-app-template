/**
 * Amazon Aurora DSQL SQL compatibility transformer and static linter.
 *
 * Ensures every migration statement complies with Aurora DSQL PostgreSQL compatibility rules
 * (single DDL per transaction, `CREATE INDEX ASYNC IF NOT EXISTS`, no `SERIAL`/`SAVEPOINT`/
 * `TRUNCATE`/`TRIGGER`/`TEMP TABLE`/`CREATE TYPE`/`PL/pgSQL`, and supported `ALTER TABLE` forms).
 */

/**
 * Replaces string/quoted-identifier contents with `x` and comments/dollar-quotes with spaces,
 * preserving character offsets so edits can be applied cleanly to the original SQL statement.
 */
export function maskSql(statement: string): string {
	let out = '';
	let i = 0;
	const n = statement.length;
	const blank = (text: string) => text.replace(/[^\n]/g, ' ');
	const fill = (text: string) => text.replace(/[^\n]/g, 'x');

	while (i < n) {
		const c = statement[i];
		const next = statement[i + 1];
		let end = -1;

		if (c === "'" || c === '"') {
			const escapes =
				c === "'" && /[eE]/.test(statement[i - 1] ?? '') && !/[\w$]/.test(statement[i - 2] ?? '');
			end = i + 1;
			while (end < n) {
				if (escapes && statement[end] === '\\') {
					end += 2;
				} else if (statement[end] === c) {
					if (statement[end + 1] === c) {
						end += 2;
					} else {
						break;
					}
				} else {
					end += 1;
				}
			}
			end = Math.min(end + 1, n);
			out += c + fill(statement.slice(i + 1, end - 1)) + (end - 1 > i ? statement[end - 1] : '');
			i = end;
			continue;
		}

		if (c === '-' && next === '-') {
			end = statement.indexOf('\n', i);
			end = end === -1 ? n : end;
		} else if (c === '/' && next === '*') {
			end = statement.indexOf('*/', i + 2);
			end = end === -1 ? n : end + 2;
		} else if (c === '$') {
			const tag = /^\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/.exec(statement.slice(i));
			if (tag) {
				const close = statement.indexOf(tag[0], i + tag[0].length);
				end = close === -1 ? n : close + tag[0].length;
			}
		}

		if (end > i) {
			out += blank(statement.slice(i, end));
			i = end;
		} else {
			out += c;
			i += 1;
		}
	}

	return out;
}

const CREATE_INDEX = /^\s*CREATE\s+(UNIQUE\s+)?INDEX\b/i;
const ALTER_TABLE = /^\s*ALTER\s+TABLE\b/i;

export const IDENT = String.raw`(?:"[^"]*"|[A-Za-z_][\w$]*)`;
export const QUALIFIED = `${IDENT}(?:\\s*\\.\\s*${IDENT})?`;

const INDEX_HEAD = new RegExp(
	String.raw`^(\s*CREATE\s+(?:UNIQUE\s+)?INDEX)(\s+ASYNC\b)?(\s+IF\s+NOT\s+EXISTS\b)?(?:\s+(?!ON\b)(${IDENT}))?\s+ON\s+(?:ONLY\s+)?(${QUALIFIED})`,
	'i'
);

const ALTER_TABLE_TARGET = new RegExp(
	String.raw`^\s*ALTER\s+TABLE\s+(?:ASYNC\s+)?(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${QUALIFIED}(?:\s*\*)?`,
	'i'
);

const TABLE_HEAD = new RegExp(
	String.raw`^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QUALIFIED})`,
	'i'
);

/**
 * Rewrites a standard PostgreSQL DDL statement into Aurora DSQL syntax:
 * - `CREATE [UNIQUE] INDEX ...` -> `CREATE [UNIQUE] INDEX ASYNC IF NOT EXISTS ...`
 *   (removing `USING btree` and default `ASC` column modifiers)
 * - `ALTER TABLE ... VALIDATE CONSTRAINT ...` -> `ALTER TABLE ASYNC ... VALIDATE CONSTRAINT ...`
 */
export function toDsqlStatement(statement: string): string {
	const masked = maskSql(statement);
	const head = INDEX_HEAD.exec(masked);
	if (head) {
		const edits: { at: number; end: number; text: string }[] = [];
		const columnsAt = masked.indexOf('(', head.index + head[0].length);
		if (columnsAt !== -1) {
			for (const asc of masked.slice(columnsAt).matchAll(/\s+ASC\b/gi)) {
				edits.push({
					at: columnsAt + asc.index,
					end: columnsAt + asc.index + asc[0].length,
					text: ''
				});
			}
		}
		const using = /\s+USING\s+btree\b/i.exec(masked);
		if (using) {
			edits.push({ at: using.index, end: using.index + using[0].length, text: '' });
		}
		const afterIndex = head[1].length;
		const afterAsync = afterIndex + (head[2]?.length ?? 0);
		const named = head[4] !== undefined;
		const insert = `${head[2] ? '' : ' ASYNC'}${named && !head[3] ? ' IF NOT EXISTS' : ''}`;
		if (insert) {
			edits.push({
				at: head[2] ? afterAsync : afterIndex,
				end: head[2] ? afterAsync : afterIndex,
				text: insert
			});
		}
		let out = statement;
		for (const edit of edits.sort((a, b) => b.at - a.at)) {
			out = out.slice(0, edit.at) + edit.text + out.slice(edit.end);
		}
		return out;
	}

	const alter = ALTER_TABLE.exec(masked);
	if (
		alter &&
		/\bVALIDATE\s+CONSTRAINT\b/i.test(masked) &&
		!/^\s*ALTER\s+TABLE\s+ASYNC\b/i.test(masked)
	) {
		const at = alter.index + alter[0].length;
		return `${statement.slice(0, at)} ASYNC${statement.slice(at)}`;
	}

	return statement;
}

export function identName(text: string): string {
	const trimmed = text.trim();
	return trimmed.startsWith('"') ? trimmed.slice(1, -1).replace(/""/g, '"') : trimmed.toLowerCase();
}

export function qualified(text: string): { schema: string; name: string } {
	const masked = maskSql(text);
	const dot = /\s*\.\s*/.exec(masked);
	if (!dot) {
		return { schema: 'public', name: identName(text) };
	}
	return {
		schema: identName(text.slice(0, dot.index)),
		name: identName(text.slice(dot.index + dot[0].length))
	};
}

export type CreatedObject =
	| { readonly kind: 'table'; readonly schema: string; readonly name: string }
	| {
			readonly kind: 'index';
			readonly schema: string;
			readonly name: string;
			readonly table: string;
	  };

export function createdObject(statement: string): CreatedObject | undefined {
	const masked = maskSql(statement);
	const index = INDEX_HEAD.exec(masked);
	if (index) {
		if (index[4] === undefined) return undefined;
		const nameAt = masked.indexOf(
			index[4],
			(index[1] + (index[2] ?? '') + (index[3] ?? '')).length
		);
		const tableAt = index.index + index[0].length - index[5].length;
		const table = qualified(statement.slice(tableAt, tableAt + index[5].length));
		return {
			kind: 'index',
			schema: table.schema,
			name: identName(statement.slice(nameAt, nameAt + index[4].length)),
			table: table.name
		};
	}

	const table = TABLE_HEAD.exec(masked);
	if (table) {
		const at = table.index + table[0].length - table[1].length;
		return { kind: 'table', ...qualified(statement.slice(at, at + table[1].length)) };
	}

	return undefined;
}

export function splitTopLevel(masked: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < masked.length; i++) {
		const c = masked[i];
		if (c === '(') depth += 1;
		else if (c === ')') depth -= 1;
		else if (c === ',' && depth === 0) {
			parts.push(masked.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(masked.slice(start));
	return parts;
}

/**
 * Returns a list of Aurora DSQL compatibility violations for a single SQL statement
 * (already transformed via `toDsqlStatement`). Empty array means compliant.
 */
export function dsqlProblems(statement: string): string[] {
	const masked = maskSql(statement).trim();
	if (!masked) return [];

	const problems: string[] = [];
	const has = (pattern: RegExp) => pattern.test(masked);
	const body = masked.replace(/;\s*$/, '');

	if (body.includes(';')) {
		problems.push(
			'Multiple statements in one chunk are unsupported in Aurora DSQL (only 1 DDL statement per transaction, never mix DDL and DML).'
		);
	}
	if (has(/^(SAVEPOINT|RELEASE\s+SAVEPOINT|ROLLBACK\s+TO\s+SAVEPOINT)\b/i)) {
		problems.push('SAVEPOINT is unsupported in Aurora DSQL.');
	}
	if (has(/^TRUNCATE\b/i)) {
		problems.push('TRUNCATE is unsupported in Aurora DSQL (use DELETE FROM).');
	}
	if (has(/^CREATE\s+(OR\s+REPLACE\s+)?(CONSTRAINT\s+)?TRIGGER\b/i)) {
		problems.push('Triggers are unsupported in Aurora DSQL.');
	}
	if (has(/^CREATE\s+((GLOBAL|LOCAL)\s+)?(TEMP|TEMPORARY|UNLOGGED)\s+TABLE\b/i)) {
		problems.push('Temporary and UNLOGGED tables are unsupported in Aurora DSQL.');
	}
	if (has(/^CREATE\s+EXTENSION\b/i)) {
		problems.push('CREATE EXTENSION is unsupported in Aurora DSQL.');
	}
	if (has(/^CREATE\s+DATABASE\b/i)) {
		problems.push('CREATE DATABASE is unsupported in Aurora DSQL (only "postgres" exists).');
	}
	if (has(/^CREATE\s+TYPE\b/i)) {
		problems.push('CREATE TYPE is unsupported in Aurora DSQL (use TEXT with CHECK constraints).');
	}
	if (has(/\bLANGUAGE\s+PLPGSQL\b/i) || has(/^DO\b/i)) {
		problems.push('PL/pgSQL and DO blocks are unsupported in Aurora DSQL.');
	}
	if (has(/\b(SMALL|BIG)?SERIAL\d?\b/i)) {
		problems.push('SERIAL types are unsupported in Aurora DSQL (use UUID or IDENTITY columns).');
	}
	if (has(/^CREATE\s+TABLE\b/i) && has(/\b(PARTITION\s+BY|INHERITS|TABLESPACE)\b/i)) {
		problems.push('PARTITION BY, INHERITS, and TABLESPACE are unsupported in Aurora DSQL.');
	}

	if (has(CREATE_INDEX)) {
		if (!has(/^CREATE\s+(UNIQUE\s+)?INDEX\s+ASYNC\b/i)) {
			problems.push('CREATE INDEX must use ASYNC in Aurora DSQL.');
		}
		const head = INDEX_HEAD.exec(masked);
		if (head && head[4] === undefined) {
			problems.push('CREATE INDEX must specify an explicit index name in Aurora DSQL.');
		}
		if (has(/\bCONCURRENTLY\b/i)) {
			problems.push('CREATE INDEX CONCURRENTLY is unsupported in Aurora DSQL (use ASYNC).');
		}
		if (has(/\bUSING\b/i)) {
			problems.push('CREATE INDEX USING <method> is unsupported in Aurora DSQL.');
		}
		if (has(/\b(ASC|DESC)\b/i)) {
			problems.push('CREATE INDEX column ASC/DESC modifiers are unsupported in Aurora DSQL.');
		}
	}

	if (has(ALTER_TABLE)) {
		const actions = splitTopLevel(masked.replace(ALTER_TABLE_TARGET, ''));
		for (const action of actions) {
			const addColumn =
				/^\s*ADD\s+(?!(?:CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|EXCLUDE)\b)(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?\S+(.*)$/is.exec(
					action
				);
			if (
				addColumn &&
				/\b(NOT\s+NULL|DEFAULT|PRIMARY\s+KEY|UNIQUE|REFERENCES|CHECK|GENERATED)\b/i.test(
					addColumn[1]
				)
			) {
				problems.push(
					'ALTER TABLE ADD COLUMN cannot include constraints or DEFAULT in Aurora DSQL.'
				);
			}
			if (
				/^\s*ADD\s+(CONSTRAINT\s+\S+\s+)?(FOREIGN\s+KEY|CHECK)\b/i.test(action) &&
				!/\bNOT\s+VALID\b/i.test(action)
			) {
				problems.push('ALTER TABLE ADD FOREIGN KEY / CHECK must specify NOT VALID in Aurora DSQL.');
			}
			if (/\bADD\s+(CONSTRAINT\s+\S+\s+)?(PRIMARY\s+KEY|UNIQUE)\s*\(/i.test(action)) {
				problems.push('ALTER TABLE ADD PRIMARY KEY / UNIQUE(...) is unsupported in Aurora DSQL.');
			}
			if (/\bALTER\s+(COLUMN\s+)?\S+\s+(SET\s+DATA\s+)?TYPE\b/i.test(action)) {
				problems.push('ALTER TABLE ALTER COLUMN TYPE is unsupported in Aurora DSQL.');
			}
			if (/\bSET\s+NOT\s+NULL\b/i.test(action)) {
				problems.push('ALTER TABLE SET NOT NULL is unsupported in Aurora DSQL.');
			}
		}
	}

	return problems;
}
