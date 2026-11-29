import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { DsqlSigner } from '@aws-sdk/dsql-signer';
import type { RuntimeSources } from './runtime-env.js';

/** Per-call AWS SDK timeout kept well below Lambda Web Functions' 10s startup limit. */
export const CALL_TIMEOUT_MS = 4000;

/** Short-lived DSQL IAM auth token TTL in seconds (checked only during connection startup). */
export const DSQL_TOKEN_SECONDS = 60;

/** Built-in Aurora DSQL admin database role authenticated via `dsql:DbConnectAdmin`. */
export const DSQL_ADMIN_ROLE = 'admin';

export function awsSources(): RuntimeSources {
	const secrets = new SecretsManagerClient({ maxAttempts: 2 });
	const ssm = new SSMClient({ maxAttempts: 2 });
	const signers = new Map<string, DsqlSigner>();

	return {
		async secret(id) {
			const out = await secrets.send(new GetSecretValueCommand({ SecretId: id }), {
				abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS)
			});
			return out.SecretString ?? '';
		},

		async parameter(name) {
			const out = await ssm.send(new GetParameterCommand({ Name: name }), {
				abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS)
			});
			return out.Parameter?.Value ?? '';
		},

		async dsqlToken(hostname, role) {
			let signer = signers.get(hostname);
			if (!signer) {
				signer = new DsqlSigner({ hostname, expiresIn: DSQL_TOKEN_SECONDS });
				signers.set(hostname, signer);
			}
			return role === DSQL_ADMIN_ROLE
				? signer.getDbConnectAdminAuthToken()
				: signer.getDbConnectAuthToken();
		}
	};
}
