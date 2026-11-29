/**
 * Self-contained Bun script executed by the one-off `db-bootstrap` ECS Fargate task
 * inside the `apps/web` distroless container (`oven/bun:distroless` + `pg` + `/certs/rds-global-bundle.pem`).
 *
 * Responsibilities (idempotent):
 * 1. Connect to Aurora PostgreSQL as `dbadmin` over TLS (`sslmode=verify-full` with pinned RDS CA bundle).
 * 2. Create/update least-privilege roles (`migrator`, `auth_user`, `app_user`) with generated Secrets Manager passwords.
 * 3. Create isolated `auth` and `app` schemas owned by `migrator`, pin per-role `search_path`, and apply
 *    grants/default privileges matching `docker/postgres/initdb.d/01-init.sql`.
 * 4. Persist connection URLs (`url` JSON field with `sslmode=verify-full&sslrootcert=/certs/rds-global-bundle.pem`)
 *    into `MIGRATOR_SECRET_ARN` and `APP_USER_SECRET_ARN` using ECS Task Role credentials so `api-migrate`
 *    and `apps/api` (sqlx) receive ready-to-use `DATABASE_URL` values via ECS Secrets injection.
 */

export const DB_BOOTSTRAP_SCRIPT = `
import { createHash, createHmac } from 'node:crypto';
import pg from 'pg';

const req = (name) => {
  const v = process.env[name];
  if (!v) throw new Error('missing required env var: ' + name);
  return v;
};

const host = req('DB_HOST');
const port = req('DB_PORT');
const dbName = req('DB_NAME');
const masterUser = req('DB_MASTER_USER');
const rootCert = req('RDS_ROOT_CERT');
const region = req('AWS_REGION');
const migratorPass = req('MIGRATOR_PASSWORD');
const authUserPass = req('AUTH_USER_PASSWORD');
const appUserPass = req('APP_USER_PASSWORD');
const migratorSecretArn = req('MIGRATOR_SECRET_ARN');
const appUserSecretArn = req('APP_USER_SECRET_ARN');

const buildUrl = (user, pass) =>
  'postgres://' + encodeURIComponent(user) + ':' + encodeURIComponent(pass) + '@' + host + ':' + port + '/' + dbName +
  '?sslmode=verify-full&sslrootcert=' + rootCert;

const client = new pg.Client({
  connectionString: 'postgres://' + encodeURIComponent(masterUser) + '@' + host + ':' + port + '/' + dbName +
    '?sslmode=verify-full&sslrootcert=' + rootCert,
});

await client.connect();
try {
  // 1. Harden public schema.
  await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');

  // 2. Create or update least-privilege roles (idempotent; passwords synced from Secrets Manager).
  await client.query(
    \`DO $do$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'migrator') THEN
        EXECUTE format('CREATE ROLE migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L', $1);
      ELSE
        EXECUTE format('ALTER ROLE migrator WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L', $1);
      END IF;

      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'auth_user') THEN
        EXECUTE format('CREATE ROLE auth_user LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L', $2);
      ELSE
        EXECUTE format('ALTER ROLE auth_user WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L', $2);
      END IF;

      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
        EXECUTE format('CREATE ROLE app_user LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L', $3);
      ELSE
        EXECUTE format('ALTER ROLE app_user WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L', $3);
      END IF;
    END
    $do$;\`,
    [migratorPass, authUserPass, appUserPass],
  );

  // 3. Aurora master (rds_superuser) must hold membership in migrator to set schema ownership and default privileges.
  await client.query('GRANT migrator TO ' + pg.escapeIdentifier(masterUser));
  await client.query('GRANT CONNECT ON DATABASE ' + pg.escapeIdentifier(dbName) + ' TO migrator, auth_user, app_user');
  await client.query('GRANT CREATE ON DATABASE ' + pg.escapeIdentifier(dbName) + ' TO migrator');

  // 4. Create isolated schemas owned by migrator.
  await client.query('CREATE SCHEMA IF NOT EXISTS auth AUTHORIZATION migrator');
  await client.query('CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION migrator');
  await client.query('REVOKE ALL ON SCHEMA auth FROM PUBLIC');
  await client.query('REVOKE ALL ON SCHEMA app FROM PUBLIC');

  // 5. Pin per-role search_path.
  await client.query('ALTER ROLE auth_user IN DATABASE ' + pg.escapeIdentifier(dbName) + ' SET search_path = auth');
  await client.query('ALTER ROLE app_user IN DATABASE ' + pg.escapeIdentifier(dbName) + ' SET search_path = app');

  // 6. Grant auth_user DML privileges on auth schema ONLY (zero access to app).
  await client.query('GRANT USAGE, CREATE ON SCHEMA auth TO auth_user');
  await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA auth TO auth_user');
  await client.query('GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA auth TO auth_user');
  await client.query('ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA auth GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO auth_user');
  await client.query('ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA auth GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO auth_user');

  // 7. Grant app_user DML privileges on app schema ONLY (zero access to auth).
  await client.query('GRANT USAGE ON SCHEMA app TO app_user');
  await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO app_user');
  await client.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA app TO app_user');
  await client.query('ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA app GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user');
  await client.query('ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA app GRANT USAGE, SELECT ON SEQUENCES TO app_user');
} finally {
  await client.end();
}

// 8. Sync connection URL JSON field into Secrets Manager using ECS Task Role credentials (SigV4).
const relUri = req('AWS_CONTAINER_CREDENTIALS_RELATIVE_URI');
const credRes = await fetch('http://169.254.170.2' + relUri);
if (!credRes.ok) throw new Error('failed to fetch ECS task credentials: ' + credRes.status);
const creds = await credRes.json();

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

async function putSecret(secretId, payload) {
  const body = JSON.stringify({ SecretId: secretId, SecretString: JSON.stringify(payload) });
  const endpointHost = 'secretsmanager.' + region + '.amazonaws.com';
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\\.\\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const service = 'secretsmanager';
  const headers = {
    'content-type': 'application/x-amz-json-1.1',
    host: endpointHost,
    'x-amz-date': amzDate,
    'x-amz-security-token': creds.Token,
    'x-amz-target': 'secretsmanager.PutSecretValue',
  };
  const signedHeaders = Object.keys(headers).sort().join(';');
  const canonicalHeaders = Object.keys(headers).sort().map((k) => k + ':' + headers[k] + '\\n').join('');
  const canonicalRequest = ['POST', '/', '', canonicalHeaders, signedHeaders, sha256(body)].join('\\n');
  const scope = [dateStamp, region, service, 'aws4_request'].join('/');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\\n');
  const kDate = hmac('AWS4' + creds.SecretAccessKey, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  headers.authorization =
    'AWS4-HMAC-SHA256 Credential=' + creds.AccessKeyId + '/' + scope +
    ', SignedHeaders=' + signedHeaders + ', Signature=' + signature;

  const res = await fetch('https://' + endpointHost + '/', { method: 'POST', headers, body });
  if (!res.ok) {
    const text = await res.text();
    throw new Error('PutSecretValue failed (' + res.status + '): ' + text);
  }
}

await putSecret(migratorSecretArn, {
  username: 'migrator',
  password: migratorPass,
  url: buildUrl('migrator', migratorPass),
});
await putSecret(appUserSecretArn, {
  username: 'app_user',
  password: appUserPass,
  url: buildUrl('app_user', appUserPass),
});

console.log('db-bootstrap completed successfully');
`.trim();
