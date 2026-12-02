use std::fs::File;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use chrono::{SecondsFormat, Utc};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::{DialogExt, FilePath};

use crate::auth::{self, AuthState};
use crate::dto::{
    AppInfo, AuthBootstrapState, AuthStatusResponse, DevHint, ExportResult, ImportResult, PetItem,
    PetListResponse, PetStatus, TodoItem, UserProfile,
};
use crate::error::{AppError, AppResult};
use crate::json_io;
use crate::petstore::{self, PetApiClient};
use crate::repo::{AppStore, NewUser};

/// Shared application services held in Tauri state.
pub struct AppServices {
    pub store: Arc<dyn AppStore>,
    pub auth: Arc<AuthState>,
    pub pet_api: Arc<dyn PetApiClient>,
    pub dev_hint: Option<DevHint>,
    pub single_instance_enabled: bool,
}

#[tauri::command]
pub fn auth_status(services: State<'_, AppServices>) -> AppResult<AuthStatusResponse> {
    if let Some(user) = services.auth.current_user()? {
        return Ok(AuthStatusResponse {
            state: AuthBootstrapState::Authenticated,
            user: Some(user),
            dev_hint: None,
        });
    }

    let user_count = services.store.count_users()?;
    if user_count == 0 {
        return Ok(AuthStatusResponse {
            state: AuthBootstrapState::SetupRequired,
            user: None,
            dev_hint: None,
        });
    }

    Ok(AuthStatusResponse {
        state: AuthBootstrapState::Unauthenticated,
        user: None,
        dev_hint: services.dev_hint.clone(),
    })
}

/// First-Time Setup command (release mode when `users` is empty).
/// Async so Argon2id hashing never blocks the main thread; DB lock is never held across `.await`.
#[tauri::command]
pub async fn setup_initial_user(
    email: String,
    display_name: String,
    password: String,
    services: State<'_, AppServices>,
) -> AppResult<UserProfile> {
    let valid_email = auth::validate_email(&email)?;
    let valid_name = auth::validate_display_name(&display_name)?;
    auth::validate_new_password(&password)?;

    if services.store.count_users()? > 0 {
        return Err(AppError::setup_already_completed());
    }

    let password_hash =
        tauri::async_runtime::spawn_blocking(move || auth::hash_password(&password))
            .await
            .map_err(|err| AppError::internal(format!("Password hashing task failed: {err}")))??;

    let store = Arc::clone(&services.store);
    let created = tauri::async_runtime::spawn_blocking(move || {
        store.create_initial_user(NewUser {
            email: valid_email,
            display_name: valid_name,
            password_hash,
            role: "admin".to_string(),
        })
    })
    .await
    .map_err(|err| AppError::internal(format!("Initial setup task failed: {err}")))??;

    let profile = UserProfile::from(&created);
    services.auth.set_user(profile.clone())?;
    Ok(profile)
}

/// Local password login command.
/// Async so Argon2id verification never blocks the main thread; serialized via
/// `auth.lock_verification()` so concurrent calls cannot bypass the failed-login limiter, and
/// runs a dummy Argon2id verification on unknown emails to equalize response timing.
#[tauri::command]
pub async fn login(
    email: String,
    password: String,
    services: State<'_, AppServices>,
) -> AppResult<UserProfile> {
    let _verification_gate = services.auth.lock_verification().await;
    services.auth.check_login_allowed(Instant::now())?;

    let trimmed_email = email.trim().to_ascii_lowercase();
    if trimmed_email.is_empty() || password.is_empty() {
        services.auth.record_login_failure(Instant::now())?;
        return Err(AppError::invalid_credentials());
    }

    let store = Arc::clone(&services.store);
    let email_lookup = trimmed_email.clone();
    let user_opt = tauri::async_runtime::spawn_blocking(move || store.find_by_email(&email_lookup))
        .await
        .map_err(|err| AppError::internal(format!("User lookup task failed: {err}")))??;

    // Unknown emails are verified against a dummy hash so both failure cases do the same work.
    let stored_hash = user_opt.as_ref().map(|user| user.password_hash.clone());
    let verified = tauri::async_runtime::spawn_blocking(move || {
        let hash = stored_hash
            .as_deref()
            .unwrap_or_else(|| auth::dummy_password_hash());
        auth::verify_password(&password, hash)
    })
    .await
    .map_err(|err| AppError::internal(format!("Password verification task failed: {err}")))?;

    let Some(user) = user_opt.filter(|_| verified) else {
        services.auth.record_login_failure(Instant::now())?;
        return Err(AppError::invalid_credentials());
    };

    let profile = UserProfile::from(&user);
    services.auth.set_user(profile.clone())?;
    Ok(profile)
}

/// Authenticated password change command (async for Argon2id verify + hash; shares the
/// failed-attempt throttle and verification gate with `login`).
#[tauri::command]
pub async fn change_password(
    current_password: String,
    new_password: String,
    services: State<'_, AppServices>,
) -> AppResult<()> {
    let active_user = services.auth.require_user()?;
    auth::validate_new_password(&new_password)?;

    let _verification_gate = services.auth.lock_verification().await;
    services.auth.check_login_allowed(Instant::now())?;

    let store = Arc::clone(&services.store);
    let user_id = active_user.id.clone();
    let record = tauri::async_runtime::spawn_blocking(move || store.find_by_id(&user_id))
        .await
        .map_err(|err| AppError::internal(format!("User lookup task failed: {err}")))??
        .ok_or_else(|| AppError::not_found("User account not found."))?;

    let existing_hash = record.password_hash;
    let hash_result = tauri::async_runtime::spawn_blocking(move || {
        if !auth::verify_password(&current_password, &existing_hash) {
            return Err(AppError::invalid_credentials());
        }
        auth::hash_password(&new_password)
    })
    .await
    .map_err(|err| AppError::internal(format!("Password update task failed: {err}")))?;

    let new_hash = match hash_result {
        Ok(hash) => hash,
        Err(err) => {
            services.auth.record_login_failure(Instant::now())?;
            return Err(err);
        }
    };

    let store = Arc::clone(&services.store);
    let user_id = active_user.id;
    tauri::async_runtime::spawn_blocking(move || store.update_password_hash(&user_id, &new_hash))
        .await
        .map_err(|err| AppError::internal(format!("Database update task failed: {err}")))??;

    services.auth.clear_failures()?;
    Ok(())
}

#[tauri::command]
pub fn logout(services: State<'_, AppServices>) -> AppResult<()> {
    services.auth.clear_user()
}

#[tauri::command]
pub fn list_todos(services: State<'_, AppServices>) -> AppResult<Vec<TodoItem>> {
    let user = services.auth.require_user()?;
    let items = services.store.list_by_user(&user.id)?;
    Ok(items.into_iter().map(TodoItem::from).collect())
}

#[tauri::command]
pub fn create_todo(title: String, services: State<'_, AppServices>) -> AppResult<TodoItem> {
    let user = services.auth.require_user()?;
    let clean_title = json_io::validate_todo_title(&title)?;
    let created = services.store.create(&user.id, &clean_title)?;
    Ok(TodoItem::from(created))
}

#[tauri::command]
pub fn toggle_todo(
    id: String,
    completed: bool,
    services: State<'_, AppServices>,
) -> AppResult<TodoItem> {
    let user = services.auth.require_user()?;
    let updated = services.store.toggle(&user.id, id.trim(), completed)?;
    Ok(TodoItem::from(updated))
}

#[tauri::command]
pub fn update_todo_title(
    id: String,
    title: String,
    services: State<'_, AppServices>,
) -> AppResult<TodoItem> {
    let user = services.auth.require_user()?;
    let clean_title = json_io::validate_todo_title(&title)?;
    let updated = services
        .store
        .update_title(&user.id, id.trim(), &clean_title)?;
    Ok(TodoItem::from(updated))
}

#[tauri::command]
pub fn delete_todo(id: String, services: State<'_, AppServices>) -> AppResult<()> {
    let user = services.auth.require_user()?;
    services.store.delete(&user.id, id.trim())
}

/// Opens a native save dialog asynchronously and writes the authenticated user's todos as JSON.
/// Never holds the SQLite mutex across the dialog await or file I/O.
#[tauri::command]
pub async fn export_todos_json(
    app: AppHandle,
    services: State<'_, AppServices>,
) -> AppResult<ExportResult> {
    let user = services.auth.require_user()?;

    // Read snapshot and drop DB lock before opening the native save dialog.
    let store = Arc::clone(&services.store);
    let user_id = user.id.clone();
    let todos = tauri::async_runtime::spawn_blocking(move || store.list_by_user(&user_id))
        .await
        .map_err(|err| AppError::internal(format!("Failed to load todos for export: {err}")))??;

    let (tx, rx) = tokio::sync::oneshot::channel::<Option<FilePath>>();
    app.dialog()
        .file()
        .set_file_name("todos-export.json")
        .add_filter("JSON", &["json"])
        .save_file(move |file_path| {
            let _ = tx.send(file_path);
        });

    let chosen = rx
        .await
        .map_err(|_| AppError::internal("Save file dialog closed unexpectedly."))?;
    let Some(file_path) = chosen else {
        return Ok(ExportResult {
            exported_count: 0,
            file_name: None,
            cancelled: true,
        });
    };

    let path: PathBuf = file_path
        .into_path()
        .map_err(|err| AppError::io(format!("Selected export path is not a local file: {err}")))?;
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_string);
    let exported_count = todos.len();
    let exported_at = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);

    tauri::async_runtime::spawn_blocking(move || {
        let bytes = json_io::serialize_export(&todos, exported_at)?;
        std::fs::write(&path, bytes)
            .map_err(|err| AppError::io(format!("Failed to write export file: {err}")))
    })
    .await
    .map_err(|err| AppError::internal(format!("Export file write task failed: {err}")))??;

    Ok(ExportResult {
        exported_count,
        file_name,
        cancelled: false,
    })
}

/// Opens a native file picker asynchronously, reads at most 1 MiB, validates the JSON schema,
/// and appends todos atomically under the authenticated user.
#[tauri::command]
pub async fn import_todos_json(
    app: AppHandle,
    services: State<'_, AppServices>,
) -> AppResult<ImportResult> {
    let user = services.auth.require_user()?;

    let (tx, rx) = tokio::sync::oneshot::channel::<Option<FilePath>>();
    app.dialog()
        .file()
        .add_filter("JSON", &["json"])
        .pick_file(move |file_path| {
            let _ = tx.send(file_path);
        });

    let chosen = rx
        .await
        .map_err(|_| AppError::internal("Open file dialog closed unexpectedly."))?;
    let Some(file_path) = chosen else {
        return Ok(ImportResult {
            imported_count: 0,
            cancelled: true,
        });
    };

    let path: PathBuf = file_path
        .into_path()
        .map_err(|err| AppError::io(format!("Selected import path is not a local file: {err}")))?;

    let validated = tauri::async_runtime::spawn_blocking(move || {
        let file = File::open(&path)
            .map_err(|err| AppError::io(format!("Failed to open import file: {err}")))?;
        let bytes = json_io::read_bounded_import_bytes(file)?;
        json_io::parse_and_validate_import(&bytes)
    })
    .await
    .map_err(|err| AppError::internal(format!("Import file read task failed: {err}")))??;

    let store = Arc::clone(&services.store);
    let user_id = user.id;
    let imported_count =
        tauri::async_runtime::spawn_blocking(move || store.import_batch(&user_id, &validated))
            .await
            .map_err(|err| {
                AppError::internal(format!("Import transaction task failed: {err}"))
            })??;

    Ok(ImportResult {
        imported_count,
        cancelled: false,
    })
}

/// Lists pets by status from the external REST API (a local Swagger Petstore v3 server by default).
/// Requires an authenticated local session and executes asynchronously via Rust `reqwest`.
#[tauri::command]
pub async fn list_pets(
    status: PetStatus,
    services: State<'_, AppServices>,
) -> AppResult<PetListResponse> {
    let _user = services.auth.require_user()?;
    let client = Arc::clone(&services.pet_api);
    client.list_pets(status).await
}

/// Creates a pet on the external REST API (`POST /pet`).
#[tauri::command]
pub async fn create_pet(
    name: String,
    status: PetStatus,
    services: State<'_, AppServices>,
) -> AppResult<PetItem> {
    let _user = services.auth.require_user()?;
    let clean_name = petstore::validate_pet_name(&name)?;
    let client = Arc::clone(&services.pet_api);
    client.create_pet(&clean_name, status).await
}

/// Updates an existing pet on the external REST API (`PUT /pet`).
#[tauri::command]
pub async fn update_pet(
    id: String,
    name: String,
    status: PetStatus,
    services: State<'_, AppServices>,
) -> AppResult<PetItem> {
    let _user = services.auth.require_user()?;
    let parsed_id = petstore::parse_pet_id(&id)?;
    let clean_name = petstore::validate_pet_name(&name)?;
    let client = Arc::clone(&services.pet_api);
    client.update_pet(parsed_id, &clean_name, status).await
}

/// Deletes a pet on the external REST API (`DELETE /pet/{petId}`).
#[tauri::command]
pub async fn delete_pet(id: String, services: State<'_, AppServices>) -> AppResult<()> {
    let _user = services.auth.require_user()?;
    let parsed_id = petstore::parse_pet_id(&id)?;
    let client = Arc::clone(&services.pet_api);
    client.delete_pet(parsed_id).await
}

#[tauri::command]
pub fn get_app_info(app: AppHandle, services: State<'_, AppServices>) -> AppResult<AppInfo> {
    let build_mode = if cfg!(debug_assertions) {
        "debug"
    } else {
        "release"
    };
    Ok(AppInfo {
        version: app.package_info().version.to_string(),
        build_mode: build_mode.to_string(),
        database_status: "ready".to_string(),
        single_instance_enabled: services.single_instance_enabled,
    })
}
