use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Mutex;

use chrono::{SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::repo::{
    ImportTodoInput, NewUser, TodoRecord, TodoRepository, UserRecord, UserRepository,
};

#[derive(Debug, Clone, Copy)]
pub struct Migration {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

/// Statically ordered SQL migrations following `apps/api/migrations/` (`YYYYMMDDNNNN_<slug>.sql`).
pub const MIGRATIONS: &[Migration] = &[Migration {
    version: 202612020001,
    name: "create_initial_tables",
    sql: include_str!("../migrations/202612020001_create_initial_tables.sql"),
}];

pub struct SqliteStore {
    conn: Mutex<Connection>,
}

impl SqliteStore {
    /// Opens (or creates) a SQLite database file, applies PRAGMAs, and runs pending migrations.
    pub fn open_file(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|err| {
                AppError::io(format!(
                    "Failed to create database directory {}: {err}",
                    parent.display()
                ))
            })?;
        }
        let conn = Connection::open(path).map_err(|err| {
            AppError::database(format!(
                "Failed to open SQLite database at {}: {err}",
                path.display()
            ))
        })?;
        configure_connection(&conn, true)?;
        run_migrations(&mut { conn }, MIGRATIONS)
    }

    /// Opens an in-memory SQLite database for tests.
    pub fn open_in_memory() -> AppResult<Self> {
        Self::open_in_memory_with_migrations(MIGRATIONS)
    }

    pub fn open_in_memory_with_migrations(migrations: &[Migration]) -> AppResult<Self> {
        let conn = Connection::open_in_memory()
            .map_err(|err| AppError::database(format!("Failed to open in-memory SQLite: {err}")))?;
        configure_connection(&conn, false)?;
        run_migrations(&mut { conn }, migrations)
    }

    fn lock_conn(&self) -> AppResult<std::sync::MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| AppError::internal("SQLite connection mutex poisoned."))
    }
}

fn configure_connection(conn: &Connection, enable_wal: bool) -> AppResult<()> {
    let pragmas = if enable_wal {
        "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;"
    } else {
        "PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;"
    };
    conn.execute_batch(pragmas)
        .map_err(|err| AppError::database(format!("Failed to configure SQLite PRAGMAs: {err}")))
}

/// Applies all unrecorded migrations in ascending `YYYYMMDDNNNN` order (`known \ recorded`),
/// failing closed before applying anything if `schema_migrations` contains any version
/// unknown to this binary (`recorded ⊆ known`).
fn run_migrations(conn: &mut Connection, migrations: &[Migration]) -> AppResult<SqliteStore> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL
        );",
    )
    .map_err(|err| {
        AppError::database(format!("Failed to create schema_migrations table: {err}"))
    })?;

    let known_versions: BTreeSet<i64> = migrations.iter().map(|m| m.version).collect();
    let recorded_versions = read_recorded_versions(conn)?;

    let unknown: Vec<i64> = recorded_versions
        .difference(&known_versions)
        .copied()
        .collect();
    if !unknown.is_empty() {
        return Err(AppError::incompatible_schema(format!(
            "Database contains schema migration version(s) {unknown:?} unknown to this application build. Upgrade the application before opening this database."
        )));
    }

    let mut pending: Vec<&Migration> = migrations
        .iter()
        .filter(|m| !recorded_versions.contains(&m.version))
        .collect();
    pending.sort_by_key(|m| m.version);

    for migration in pending {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| {
                AppError::database(format!(
                    "Failed to begin transaction for migration {} ({}): {err}",
                    migration.version, migration.name
                ))
            })?;
        tx.execute_batch(migration.sql).map_err(|err| {
            AppError::database(format!(
                "Failed to apply migration {} ({}): {err}",
                migration.version, migration.name
            ))
        })?;
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![migration.version, now_rfc3339()],
        )
        .map_err(|err| {
            AppError::database(format!(
                "Failed to record migration {} ({}): {err}",
                migration.version, migration.name
            ))
        })?;
        tx.commit().map_err(|err| {
            AppError::database(format!(
                "Failed to commit migration {} ({}): {err}",
                migration.version, migration.name
            ))
        })?;
    }

    Ok(SqliteStore {
        conn: Mutex::new(std::mem::replace(
            conn,
            Connection::open_in_memory()
                .map_err(|err| AppError::database(format!("Failed to swap connection: {err}")))?,
        )),
    })
}

fn read_recorded_versions(conn: &Connection) -> AppResult<BTreeSet<i64>> {
    let mut stmt = conn
        .prepare("SELECT version FROM schema_migrations")
        .map_err(|err| AppError::database(format!("Failed to query schema_migrations: {err}")))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, i64>(0))
        .map_err(|err| AppError::database(format!("Failed to iterate schema_migrations: {err}")))?;

    let mut versions = BTreeSet::new();
    for row in rows {
        let v = row.map_err(|err| {
            AppError::database(format!("Failed to read migration version: {err}"))
        })?;
        versions.insert(v);
    }
    Ok(versions)
}

fn now_rfc3339() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn map_user_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<UserRecord> {
    Ok(UserRecord {
        id: row.get(0)?,
        email: row.get(1)?,
        display_name: row.get(2)?,
        password_hash: row.get(3)?,
        role: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

fn map_todo_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TodoRecord> {
    let completed: i64 = row.get(3)?;
    Ok(TodoRecord {
        id: row.get(0)?,
        user_id: row.get(1)?,
        title: row.get(2)?,
        completed: completed != 0,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

impl UserRepository for SqliteStore {
    fn count_users(&self) -> AppResult<u64> {
        let conn = self.lock_conn()?;
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM users", [], |row| row.get(0))
            .map_err(|err| AppError::database(format!("Failed to count users: {err}")))?;
        Ok(u64::try_from(count).unwrap_or(0))
    }

    fn find_by_email(&self, email: &str) -> AppResult<Option<UserRecord>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, email, display_name, password_hash, role, created_at, updated_at
             FROM users WHERE email = ?1 COLLATE NOCASE",
            params![email.trim()],
            map_user_row,
        )
        .optional()
        .map_err(|err| AppError::database(format!("Failed to query user by email: {err}")))
    }

    fn find_by_id(&self, id: &str) -> AppResult<Option<UserRecord>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, email, display_name, password_hash, role, created_at, updated_at
             FROM users WHERE id = ?1",
            params![id],
            map_user_row,
        )
        .optional()
        .map_err(|err| AppError::database(format!("Failed to query user by id: {err}")))
    }

    fn create_user(&self, user: NewUser) -> AppResult<UserRecord> {
        let conn = self.lock_conn()?;
        insert_user(&conn, user)
    }

    fn create_initial_user(&self, user: NewUser) -> AppResult<UserRecord> {
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| {
                AppError::database(format!("Failed to begin initial user setup tx: {err}"))
            })?;
        let count: i64 = tx
            .query_row("SELECT COUNT(*) FROM users", [], |row| row.get(0))
            .map_err(|err| AppError::database(format!("Failed to check user count: {err}")))?;
        if count > 0 {
            return Err(AppError::setup_already_completed());
        }
        let created = insert_user(&tx, user)?;
        tx.commit().map_err(|err| {
            AppError::database(format!("Failed to commit initial user setup: {err}"))
        })?;
        Ok(created)
    }

    fn update_password_hash(&self, user_id: &str, password_hash: &str) -> AppResult<()> {
        let conn = self.lock_conn()?;
        let updated = conn
            .execute(
                "UPDATE users SET password_hash = ?1, updated_at = ?2 WHERE id = ?3",
                params![password_hash, now_rfc3339(), user_id],
            )
            .map_err(|err| AppError::database(format!("Failed to update password hash: {err}")))?;
        if updated == 0 {
            return Err(AppError::not_found("User account not found."));
        }
        Ok(())
    }
}

fn insert_user(conn: &Connection, user: NewUser) -> AppResult<UserRecord> {
    let now = now_rfc3339();
    let record = UserRecord {
        id: Uuid::new_v4().to_string(),
        email: user.email.trim().to_ascii_lowercase(),
        display_name: user.display_name.trim().to_string(),
        password_hash: user.password_hash,
        role: user.role,
        created_at: now.clone(),
        updated_at: now,
    };

    conn.execute(
        "INSERT INTO users (id, email, display_name, password_hash, role, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            record.id,
            record.email,
            record.display_name,
            record.password_hash,
            record.role,
            record.created_at,
            record.updated_at,
        ],
    )
    .map_err(|err| AppError::database(format!("Failed to insert user: {err}")))?;

    Ok(record)
}

impl TodoRepository for SqliteStore {
    fn list_by_user(&self, user_id: &str) -> AppResult<Vec<TodoRecord>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, user_id, title, completed, created_at, updated_at
                 FROM todos
                 WHERE user_id = ?1
                 ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|err| {
                AppError::database(format!("Failed to prepare todo list query: {err}"))
            })?;
        let rows = stmt
            .query_map(params![user_id], map_todo_row)
            .map_err(|err| AppError::database(format!("Failed to query todos: {err}")))?;

        let mut items = Vec::new();
        for row in rows {
            items.push(
                row.map_err(|err| AppError::database(format!("Failed to read todo row: {err}")))?,
            );
        }
        Ok(items)
    }

    fn create(&self, user_id: &str, title: &str) -> AppResult<TodoRecord> {
        let conn = self.lock_conn()?;
        let now = now_rfc3339();
        let record = TodoRecord {
            id: Uuid::new_v4().to_string(),
            user_id: user_id.to_string(),
            title: title.to_string(),
            completed: false,
            created_at: now.clone(),
            updated_at: now,
        };
        conn.execute(
            "INSERT INTO todos (id, user_id, title, completed, created_at, updated_at)
             VALUES (?1, ?2, ?3, 0, ?4, ?5)",
            params![
                record.id,
                record.user_id,
                record.title,
                record.created_at,
                record.updated_at,
            ],
        )
        .map_err(|err| AppError::database(format!("Failed to create todo: {err}")))?;
        Ok(record)
    }

    fn toggle(&self, user_id: &str, todo_id: &str, completed: bool) -> AppResult<TodoRecord> {
        let conn = self.lock_conn()?;
        let now = now_rfc3339();
        let updated = conn
            .execute(
                "UPDATE todos SET completed = ?1, updated_at = ?2 WHERE id = ?3 AND user_id = ?4",
                params![i64::from(completed), now, todo_id, user_id],
            )
            .map_err(|err| AppError::database(format!("Failed to toggle todo: {err}")))?;
        if updated == 0 {
            return Err(AppError::not_found("Todo item not found."));
        }
        conn.query_row(
            "SELECT id, user_id, title, completed, created_at, updated_at
             FROM todos WHERE id = ?1 AND user_id = ?2",
            params![todo_id, user_id],
            map_todo_row,
        )
        .map_err(|err| AppError::database(format!("Failed to reload toggled todo: {err}")))
    }

    fn update_title(&self, user_id: &str, todo_id: &str, title: &str) -> AppResult<TodoRecord> {
        let conn = self.lock_conn()?;
        let now = now_rfc3339();
        let updated = conn
            .execute(
                "UPDATE todos SET title = ?1, updated_at = ?2 WHERE id = ?3 AND user_id = ?4",
                params![title, now, todo_id, user_id],
            )
            .map_err(|err| AppError::database(format!("Failed to update todo title: {err}")))?;
        if updated == 0 {
            return Err(AppError::not_found("Todo item not found."));
        }
        conn.query_row(
            "SELECT id, user_id, title, completed, created_at, updated_at
             FROM todos WHERE id = ?1 AND user_id = ?2",
            params![todo_id, user_id],
            map_todo_row,
        )
        .map_err(|err| AppError::database(format!("Failed to reload updated todo: {err}")))
    }

    fn delete(&self, user_id: &str, todo_id: &str) -> AppResult<()> {
        let conn = self.lock_conn()?;
        let deleted = conn
            .execute(
                "DELETE FROM todos WHERE id = ?1 AND user_id = ?2",
                params![todo_id, user_id],
            )
            .map_err(|err| AppError::database(format!("Failed to delete todo: {err}")))?;
        if deleted == 0 {
            return Err(AppError::not_found("Todo item not found."));
        }
        Ok(())
    }

    fn import_batch(&self, user_id: &str, items: &[ImportTodoInput]) -> AppResult<usize> {
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| AppError::database(format!("Failed to begin import tx: {err}")))?;
        let now = now_rfc3339();
        for item in items {
            tx.execute(
                "INSERT INTO todos (id, user_id, title, completed, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    Uuid::new_v4().to_string(),
                    user_id,
                    item.title,
                    i64::from(item.completed),
                    now,
                    now,
                ],
            )
            .map_err(|err| AppError::database(format!("Failed to import todo item: {err}")))?;
        }
        tx.commit()
            .map_err(|err| AppError::database(format!("Failed to commit import tx: {err}")))?;
        Ok(items.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;

    fn sample_user(email: &str) -> NewUser {
        NewUser {
            email: email.to_string(),
            display_name: "Test User".to_string(),
            password_hash: "$argon2id$v=19$m=19456,t=2,p=1$fake$hash".to_string(),
            role: "user".to_string(),
        }
    }

    #[test]
    fn migrations_apply_set_difference_including_older_merged_version() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db_path = dir.path().join("app.db");

        // Release N ships 202612020001 and 202612050001.
        let m1 = MIGRATIONS[0];
        let m_newer = Migration {
            version: 202612050001,
            name: "add_notes_table",
            sql: "CREATE TABLE notes (id TEXT PRIMARY KEY);",
        };
        {
            let mut conn = Connection::open(&db_path).expect("open db");
            configure_connection(&conn, true).expect("pragmas");
            let _store = run_migrations(&mut conn, &[m1, m_newer]).expect("release N");
        }

        // Release N+1 merges a parallel branch carrying an older timestamp 202612030001.
        let m_older_branch = Migration {
            version: 202612030001,
            name: "add_tags_table",
            sql: "CREATE TABLE tags (id TEXT PRIMARY KEY);",
        };
        {
            let mut conn = Connection::open(&db_path).expect("open db");
            configure_connection(&conn, true).expect("pragmas");
            let store = run_migrations(&mut conn, &[m1, m_older_branch, m_newer])
                .expect("release N+1 should apply unrecorded older timestamp migration");
            let guard = store.lock_conn().expect("lock");
            let exists: i64 = guard
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'tags'",
                    [],
                    |row| row.get(0),
                )
                .expect("query sqlite_master");
            assert_eq!(
                exists, 1,
                "older-timestamp branch migration must be applied"
            );
        }
    }

    #[test]
    fn startup_refuses_any_unknown_recorded_migration_version() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db_path = dir.path().join("app.db");

        let m_future = Migration {
            version: 202612990001,
            name: "future_schema",
            sql: "CREATE TABLE future_only (id TEXT PRIMARY KEY);",
        };
        {
            let mut conn = Connection::open(&db_path).expect("open db");
            configure_connection(&conn, true).expect("pragmas");
            let _store = run_migrations(&mut conn, &[MIGRATIONS[0], m_future]).expect("future");
        }

        let err = match SqliteStore::open_file(&db_path) {
            Ok(_) => panic!("older binary must refuse unknown recorded schema version"),
            Err(err) => err,
        };
        assert_eq!(err.code, ErrorCode::IncompatibleSchema);
        assert!(err.message.contains("202612990001"));
    }

    #[test]
    fn todos_are_strictly_scoped_per_user_and_setup_is_once_only() {
        let store = SqliteStore::open_in_memory().expect("in-memory store");
        let u1 = store
            .create_initial_user(sample_user("alice@example.com"))
            .expect("initial user");
        let second_setup = store
            .create_initial_user(sample_user("bob@example.com"))
            .expect_err("second setup must fail");
        assert_eq!(second_setup.code, ErrorCode::SetupAlreadyCompleted);

        let u2 = store
            .create_user(sample_user("bob@example.com"))
            .expect("second user");

        let t1 = store.create(&u1.id, "Alice task").expect("create t1");
        let _t2 = store.create(&u2.id, "Bob task").expect("create t2");

        assert_eq!(store.list_by_user(&u1.id).unwrap().len(), 1);
        assert_eq!(store.list_by_user(&u2.id).unwrap().len(), 1);

        // Bob cannot mutate or delete Alice's todo.
        assert_eq!(
            store.toggle(&u2.id, &t1.id, true).unwrap_err().code,
            ErrorCode::NotFound
        );
        assert_eq!(
            store
                .update_title(&u2.id, &t1.id, "Hijacked")
                .unwrap_err()
                .code,
            ErrorCode::NotFound
        );
        assert_eq!(
            store.delete(&u2.id, &t1.id).unwrap_err().code,
            ErrorCode::NotFound
        );

        let toggled = store.toggle(&u1.id, &t1.id, true).expect("toggle");
        assert!(toggled.completed);

        let updated = store
            .update_title(&u1.id, &t1.id, "Alice updated")
            .expect("update");
        assert_eq!(updated.title, "Alice updated");

        // Import appends fresh UUIDs scoped to user 1.
        let imported = store
            .import_batch(
                &u1.id,
                &[
                    ImportTodoInput {
                        title: "Imported A".to_string(),
                        completed: false,
                    },
                    ImportTodoInput {
                        title: "Imported B".to_string(),
                        completed: true,
                    },
                ],
            )
            .expect("import");
        assert_eq!(imported, 2);
        assert_eq!(store.list_by_user(&u1.id).unwrap().len(), 3);
        assert_eq!(store.list_by_user(&u2.id).unwrap().len(), 1);
    }
}
