import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export type Handler = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

/** Lambda Web Functions sends SIGKILL 1s after SIGTERM; exit cleanly within 800ms. */
export const SHUTDOWN_MS = 800;

export interface ServerOptions {
	/** Returns the SvelteKit request handler (awaits bootstrap; rejects on bootstrap error). */
	ready: () => Promise<Handler>;
	host: string;
	port: number;
	keepAliveTimeoutMs?: number;
	headersTimeoutMs?: number;
	registerSignal?: boolean;
}

/**
 * Starts the HTTP server immediately so Lambda Web Functions' 10s startup probe passes
 * even while AWS Secrets Manager / SSM Parameter Store calls are still in flight.
 */
export function startServer(options: ServerOptions): Server {
	const { ready, host, port } = options;
	const server = createServer((req, res) => {
		ready().then(
			(handler) =>
				handler(req, res, () => {
					res.statusCode = 404;
					res.end('Not Found');
				}),
			() => {
				if (res.headersSent) {
					res.destroy();
					return;
				}
				res.writeHead(503, { 'retry-after': '1', 'cache-control': 'no-store' });
				res.end('Service Unavailable');
			}
		);
	});

	if (options.keepAliveTimeoutMs !== undefined) {
		server.keepAliveTimeout = options.keepAliveTimeoutMs;
	}
	if (options.headersTimeoutMs !== undefined) {
		server.headersTimeout = options.headersTimeoutMs;
	}

	server.listen(port, host, () => {
		console.log(`Listening on http://${host}:${port}`);
	});

	if (options.registerSignal !== false) {
		process.once('SIGTERM', () => shutdown(server));
	}

	return server;
}

/**
 * Gracefully drains the HTTP server on SIGTERM, emitting `sveltekit:shutdown` once
 * and exiting within `SHUTDOWN_MS` (800ms) so Lambda Web Functions does not SIGKILL mid-cleanup.
 */
export function shutdown(
	server: Server,
	options: {
		exit?: (code: number) => void;
		emit?: (reason: 'SIGTERM') => void;
		shutdownMs?: number;
	} = {}
): void {
	const exit = options.exit ?? ((code: number) => process.exit(code));
	const emit =
		options.emit ??
		((reason: 'SIGTERM') => {
			(process as unknown as { emit(event: string, reason: string): boolean }).emit(
				'sveltekit:shutdown',
				reason
			);
		});
	const shutdownMs = options.shutdownMs ?? SHUTDOWN_MS;

	let emitted = false;
	const emitOnce = () => {
		if (emitted) return;
		emitted = true;
		emit('SIGTERM');
	};

	server.closeIdleConnections();
	server.close(() => emitOnce());

	const timer = setTimeout(() => {
		emitOnce();
		exit(0);
	}, shutdownMs);
	timer.unref?.();
}

/**
 * Shares a single in-flight bootstrap promise across concurrent requests, retrying on failure
 * via an unref'd timer up to `maxAttempts`.
 */
export function retrying<T>(
	attempt: () => Promise<T>,
	options: {
		retryAfterMs: number;
		maxAttempts: number;
		onFailure: (error: unknown, attempts: number) => void;
		onGiveUp: () => void;
	}
): () => Promise<T> {
	let current: Promise<T> | undefined;
	let lastError: unknown;
	let failures = 0;

	const start = (): Promise<T> => {
		const running = attempt();
		current = running;
		running.catch((error: unknown) => {
			current = undefined;
			lastError = error;
			failures += 1;
			options.onFailure(error, failures);
			if (failures >= options.maxAttempts) {
				options.onGiveUp();
				return;
			}
			const timer = setTimeout(() => {
				if (!current) {
					start().catch(() => {});
				}
			}, options.retryAfterMs);
			timer.unref?.();
		});
		return running;
	};

	return () => {
		if (current) return current;
		if (failures === 0) return start();
		return Promise.reject(lastError);
	};
}
