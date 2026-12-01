use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};

pub const DATABASE_FILE_NAME: &str = "app.db";

#[cfg(debug_assertions)]
pub const DATA_DIR_OVERRIDE_ENV: &str = "DESKTOP_LOCAL_DATA_DIR";

/// Returns a debug-only database directory override when `DESKTOP_LOCAL_DATA_DIR` is set.
/// Compiled out in release builds so external environment variables cannot redirect user data.
#[cfg(debug_assertions)]
pub fn debug_data_dir_override() -> Option<PathBuf> {
    std::env::var_os(DATA_DIR_OVERRIDE_ENV)
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
}

#[cfg(not(debug_assertions))]
pub fn debug_data_dir_override() -> Option<PathBuf> {
    None
}

/// Enforces `tauri-plugin-single-instance` in release builds (and debug builds without an
/// explicit `DESKTOP_LOCAL_DATA_DIR`). Skips single-instance in debug builds when
/// `DESKTOP_LOCAL_DATA_DIR` is set so parallel worktrees can run side by side.
pub fn should_enable_single_instance() -> bool {
    should_enable_single_instance_for(cfg!(debug_assertions), debug_data_dir_override().is_some())
}

pub fn should_enable_single_instance_for(debug_build: bool, has_data_dir_override: bool) -> bool {
    if !debug_build {
        return true;
    }
    !has_data_dir_override
}

/// Resolves the directory that holds `app.db`:
/// - Debug builds with `DESKTOP_LOCAL_DATA_DIR`: uses that directory.
/// - Otherwise: `app.path().app_local_data_dir()` (`%LOCALAPPDATA%` on Windows, keeping
///   WAL-mode SQLite off Windows roaming profiles / network-redirected folders).
pub fn resolve_data_dir(app: &AppHandle) -> AppResult<PathBuf> {
    if let Some(override_dir) = debug_data_dir_override() {
        return Ok(override_dir);
    }
    app.path().app_local_data_dir().map_err(|err| {
        AppError::io(format!(
            "Failed to resolve local application data directory: {err}"
        ))
    })
}

pub fn resolve_database_path(app: &AppHandle) -> AppResult<PathBuf> {
    Ok(resolve_data_dir(app)?.join(DATABASE_FILE_NAME))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_instance_is_always_enabled_in_release_and_conditional_in_debug() {
        assert!(should_enable_single_instance_for(false, false));
        assert!(should_enable_single_instance_for(false, true));
        assert!(should_enable_single_instance_for(true, false));
        assert!(!should_enable_single_instance_for(true, true));
    }
}
