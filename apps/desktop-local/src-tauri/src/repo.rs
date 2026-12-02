use crate::error::AppResult;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserRecord {
    pub id: String,
    pub email: String,
    pub display_name: String,
    pub password_hash: String,
    pub role: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewUser {
    pub email: String,
    pub display_name: String,
    pub password_hash: String,
    pub role: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TodoRecord {
    pub id: String,
    pub user_id: String,
    pub title: String,
    pub completed: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportTodoInput {
    pub title: String,
    pub completed: bool,
}

/// Repository abstraction for user persistence.
///
/// Swap `SqliteStore` for a PostgreSQL / SQL Server / MySQL implementation in
/// enterprise derivatives without changing Tauri commands or frontend code.
pub trait UserRepository: Send + Sync {
    fn count_users(&self) -> AppResult<u64>;
    fn find_by_email(&self, email: &str) -> AppResult<Option<UserRecord>>;
    fn find_by_id(&self, id: &str) -> AppResult<Option<UserRecord>>;
    fn create_user(&self, user: NewUser) -> AppResult<UserRecord>;
    /// Atomically creates the first user only when the `users` table is empty.
    fn create_initial_user(&self, user: NewUser) -> AppResult<UserRecord>;
    fn update_password_hash(&self, user_id: &str, password_hash: &str) -> AppResult<()>;
}

/// Repository abstraction for per-user Todo persistence.
pub trait TodoRepository: Send + Sync {
    fn list_by_user(&self, user_id: &str) -> AppResult<Vec<TodoRecord>>;
    fn create(&self, user_id: &str, title: &str) -> AppResult<TodoRecord>;
    fn toggle(&self, user_id: &str, todo_id: &str, completed: bool) -> AppResult<TodoRecord>;
    fn update_title(&self, user_id: &str, todo_id: &str, title: &str) -> AppResult<TodoRecord>;
    fn delete(&self, user_id: &str, todo_id: &str) -> AppResult<()>;
    fn import_batch(&self, user_id: &str, items: &[ImportTodoInput]) -> AppResult<usize>;
}

/// Composite application store trait held in Tauri state.
pub trait AppStore: UserRepository + TodoRepository + Send + Sync {}

impl<T: UserRepository + TodoRepository + Send + Sync> AppStore for T {}
