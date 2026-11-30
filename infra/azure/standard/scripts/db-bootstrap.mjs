/**
 * Self-contained Bun script executed by the manual-trigger `db-bootstrap`
 * Azure Container Apps Job inside the `apps/web` distroless container
 * (`oven/bun:distroless` + `pg` + `/certs/azure-pg-root-ca.pem`).
 *
 * Responsibilities (idempotent):
 * 1. Connect to Azure Database for PostgreSQL 18 Flexible Server over Private VNet
 *    using TLS 1.3 (`sslmode=verify-full` with pinned Azure Root CA bundle).
 * 2. Harden the default `public` schema.
 * 3. Create or update least-privilege roles (`migrator`, `auth_user`, `app_user`)
 *    with Key Vault passwords while asserting NOSUPERUSER / NOBYPASSRLS / NOREPLICATION.
 * 4. Create isolated `migrations`, `auth`, and `app` schemas owned by `migrator`,
 *    pin per-role `search_path`, and apply grants/default privileges matching
 *    `docker/postgres/initdb.d/01-init.sql`.
 */
import pg from 'pg';

const req = (name) => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`missing required env var: ${name}`);
  }
  return value;
};

const host = req('DB_HOST');
const port = req('DB_PORT');
const dbName = req('DB_NAME');
const adminUser = req('DB_ADMIN_USER');
const rootCert = req('PGSSLROOTCERT');
const migratorPass = req('MIGRATOR_PASSWORD');
const authUserPass = req('AUTH_USER_PASSWORD');
const appUserPass = req('APP_USER_PASSWORD');

// PGPASSWORD is supplied via Azure Key Vault secret reference (`pg-admin-password`).
req('PGPASSWORD');

const client = new pg.Client({
  connectionString:
    `postgres://${encodeURIComponent(adminUser)}@${host}:${port}/${dbName}` +
    `?sslmode=verify-full&sslrootcert=${encodeURIComponent(rootCert)}`,
});

await client.connect();
try {
  // 1. Harden the default `public` schema so non-owners cannot create objects.
  await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');

  // 2. Create or update least-privilege roles (idempotent; passwords synced from Key Vault).
  // Azure Flexible Server admin (`azure_pg_admin`) is not a PostgreSQL SUPERUSER, so ALTER ROLE
  // omits NOSUPERUSER/NOREPLICATION/NOBYPASSRLS clauses and asserts the invariants from pg_roles.
  for (const [role, pass] of [
    ['migrator', migratorPass],
    ['auth_user', authUserPass],
    ['app_user', appUserPass],
  ]) {
    const existing = await client.query(
      'SELECT rolsuper, rolbypassrls, rolreplication FROM pg_roles WHERE rolname = $1',
      [role],
    );
    const roleIdent = pg.escapeIdentifier(role);
    const passLiteral = pg.escapeLiteral(pass);
    if (existing.rowCount === 0) {
      await client.query(
        `CREATE ROLE ${roleIdent} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${passLiteral}`,
      );
    } else {
      const row = existing.rows[0];
      if (row.rolsuper || row.rolbypassrls || row.rolreplication) {
        throw new Error(`Refusing to continue: role ${role} has elevated PostgreSQL attributes`);
      }
      await client.query(
        `ALTER ROLE ${roleIdent} WITH LOGIN NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD ${passLiteral}`,
      );
    }
  }

  // 3. Grant migrator membership to admin so admin can assign schema ownership & default privileges.
  const dbIdent = pg.escapeIdentifier(dbName);
  await client.query(`GRANT migrator TO ${pg.escapeIdentifier(adminUser)}`);
  await client.query(`GRANT CONNECT ON DATABASE ${dbIdent} TO migrator, auth_user, app_user`);
  await client.query(`GRANT CREATE ON DATABASE ${dbIdent} TO migrator`);

  // 4. Create isolated schemas owned by `migrator` (dedicated `migrations` schema keeps
  // sqlx::_sqlx_migrations out of `public` and invisible to runtime roles).
  await client.query('CREATE SCHEMA IF NOT EXISTS migrations AUTHORIZATION migrator');
  await client.query('CREATE SCHEMA IF NOT EXISTS auth AUTHORIZATION migrator');
  await client.query('CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION migrator');
  await client.query('REVOKE ALL ON SCHEMA migrations FROM PUBLIC');
  await client.query('REVOKE ALL ON SCHEMA auth FROM PUBLIC');
  await client.query('REVOKE ALL ON SCHEMA app FROM PUBLIC');

  // 5. Pin per-role search_path.
  await client.query(`ALTER ROLE migrator IN DATABASE ${dbIdent} SET search_path = migrations`);
  await client.query(`ALTER ROLE auth_user IN DATABASE ${dbIdent} SET search_path = auth`);
  await client.query(`ALTER ROLE app_user IN DATABASE ${dbIdent} SET search_path = app`);

  // 6. Grant `auth_user` privileges on `auth` schema ONLY (zero access to `app`).
  await client.query('GRANT USAGE, CREATE ON SCHEMA auth TO auth_user');
  await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA auth TO auth_user');
  await client.query('GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA auth TO auth_user');
  await client.query(
    'ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA auth GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO auth_user',
  );
  await client.query(
    'ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA auth GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO auth_user',
  );

  // 7. Grant `app_user` DML privileges on `app` schema ONLY (zero access to `auth`).
  await client.query('GRANT USAGE ON SCHEMA app TO app_user');
  await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO app_user');
  await client.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA app TO app_user');
  await client.query(
    'ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA app GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user',
  );
  await client.query(
    'ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA app GRANT USAGE, SELECT ON SEQUENCES TO app_user',
  );
} finally {
  await client.end();
}

console.log('Azure PostgreSQL db-bootstrap completed successfully');
