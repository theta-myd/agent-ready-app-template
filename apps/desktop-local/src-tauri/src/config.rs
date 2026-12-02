use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};

pub const DATABASE_FILE_NAME: &str = "app.db";
pub const DEBUG_DATA_SUBDIR: &str = "dev";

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

/// Resolves the SQLite database path from `base_local_data_dir`:
/// - Release builds (`debug_build = false`): always `<base>/app.db` (ignoring any override).
/// - Debug builds with an override: `<override>/app.db`.
/// - Debug builds without an override: `<base>/dev/app.db` so debug dev-seeding never writes
///   into the database a release build opens.
pub fn resolve_database_path_from(
    base_local_data_dir: &Path,
    debug_build: bool,
    debug_override: Option<&Path>,
) -> PathBuf {
    if !debug_build {
        return base_local_data_dir.join(DATABASE_FILE_NAME);
    }
    if let Some(override_dir) = debug_override {
        return override_dir.join(DATABASE_FILE_NAME);
    }
    base_local_data_dir
        .join(DEBUG_DATA_SUBDIR)
        .join(DATABASE_FILE_NAME)
}

/// Resolves the path to `app.db` using `app.path().app_local_data_dir()` (`%LOCALAPPDATA%` on
/// Windows, keeping WAL-mode SQLite off roaming profiles / network-redirected folders).
pub fn resolve_database_path(app: &AppHandle) -> AppResult<PathBuf> {
    let override_dir = debug_data_dir_override();
    if cfg!(debug_assertions) {
        if let Some(dir) = override_dir {
            return Ok(dir.join(DATABASE_FILE_NAME));
        }
    }
    let base_dir = app.path().app_local_data_dir().map_err(|err| {
        AppError::io(format!(
            "Failed to resolve local application data directory: {err}"
        ))
    })?;
    Ok(resolve_database_path_from(
        &base_dir,
        cfg!(debug_assertions),
        override_dir.as_deref(),
    ))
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

    #[test]
    fn debug_and_release_builds_never_share_default_database_file() {
        let base = Path::new("/data/com.acme.app-local");
        let custom = Path::new("/tmp/worktree-1");

        let release_default = resolve_database_path_from(base, false, None);
        let release_with_override = resolve_database_path_from(base, false, Some(custom));
        let debug_default = resolve_database_path_from(base, true, None);
        let debug_with_override = resolve_database_path_from(base, true, Some(custom));

        assert_eq!(release_default, base.join("app.db"));
        assert_eq!(
            release_with_override,
            base.join("app.db"),
            "release must ignore debug data dir overrides"
        );
        assert_eq!(debug_default, base.join("dev").join("app.db"));
        assert_ne!(
            debug_default, release_default,
            "debug default DB must be isolated from release DB"
        );
        assert_eq!(debug_with_override, custom.join("app.db"));
    }
}
