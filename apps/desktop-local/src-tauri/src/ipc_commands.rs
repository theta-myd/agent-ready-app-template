//! Single source of truth for the IPC command names exposed to the WebView.
//!
//! `build.rs` turns this list into the app ACL manifest (and the generated
//! `allow-<command>` permissions), and the crate's tests check it against
//! `generate_handler!`, `capabilities/default.json`, and the frontend IPC client.

/// Every command registered in `generate_handler!` (the tests compare the lists as sets).
pub const APP_COMMANDS: &[&str] = &[
    "auth_status",
    "setup_initial_user",
    "login",
    "change_password",
    "logout",
    "list_todos",
    "create_todo",
    "toggle_todo",
    "update_todo_title",
    "delete_todo",
    "export_todos_json",
    "import_todos_json",
    "list_pets",
    "create_pet",
    "update_pet",
    "delete_pet",
    "get_app_info",
];
