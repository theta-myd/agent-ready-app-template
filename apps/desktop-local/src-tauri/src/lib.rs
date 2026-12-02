pub mod auth;
pub mod commands;
pub mod config;
pub mod db;
#[cfg(debug_assertions)]
pub mod dev_seed;
pub mod dto;
pub mod error;
pub mod identity;
pub mod ipc_commands;
pub mod json_io;
pub mod navigation;
pub mod petstore;
pub mod repo;

#[cfg(desktop)]
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use auth::AuthState;
use commands::AppServices;
use db::SqliteStore;
use error::{AppError, ErrorCode};
use navigation::{HandoffThrottle, NavigationPolicy, NewWindowPlan, Refusal};
use repo::AppStore;
#[cfg(target_os = "macos")]
use tauri::menu::MenuItemKind;
#[cfg(desktop)]
use tauri::menu::{Menu, MenuItem, Submenu, HELP_SUBMENU_ID};
#[cfg(desktop)]
use tauri::path::BaseDirectory;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use url::Url;

#[cfg(desktop)]
const THIRD_PARTY_LICENSES_MENU_ID: &str = "third-party-licenses";
#[cfg(any(desktop, test))]
const THIRD_PARTY_LICENSES_RESOURCE: &str = "resources/licenses.html";

/// Validates that the application's bundle identifier is not a `com.example.*` template
/// placeholder in release builds.
pub fn validate_app_release_identity(app_config: &tauri::Config) -> Result<(), String> {
    identity::validate_release_identity(&app_config.identifier)
        .map_err(|errors| identity::format_release_identity_errors(&errors))
}

/// The shell keeps a single window: no second WebView is ever created.
pub fn new_window_response<R: Runtime>(_plan: &NewWindowPlan) -> NewWindowResponse<R> {
    NewWindowResponse::Deny
}

fn open_in_os_browser(app: &AppHandle, url: &Url) {
    let _ = app.opener().open_url(url.as_str(), None::<&str>);
}

#[cfg(desktop)]
fn build_app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let licenses_item = MenuItem::with_id(
        app,
        THIRD_PARTY_LICENSES_MENU_ID,
        "Third-Party Licenses",
        true,
        None::<&str>,
    )?;

    #[cfg(target_os = "macos")]
    {
        let menu = Menu::default(app)?;
        if let Some(MenuItemKind::Submenu(help_menu)) = menu.get(HELP_SUBMENU_ID) {
            help_menu.append(&licenses_item)?;
        } else {
            let help_menu =
                Submenu::with_id_and_items(app, HELP_SUBMENU_ID, "Help", true, &[&licenses_item])?;
            menu.append(&help_menu)?;
        }
        Ok(menu)
    }

    #[cfg(not(target_os = "macos"))]
    {
        let help_menu =
            Submenu::with_id_and_items(app, HELP_SUBMENU_ID, "Help", true, &[&licenses_item])?;
        Menu::with_items(app, &[&help_menu])
    }
}

#[cfg(desktop)]
fn resolve_licenses_path(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(path) = app
        .path()
        .resolve(THIRD_PARTY_LICENSES_RESOURCE, BaseDirectory::Resource)
    {
        if path.is_file() {
            return Some(path);
        }
    }

    #[cfg(debug_assertions)]
    {
        let dev_path =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(THIRD_PARTY_LICENSES_RESOURCE);
        if dev_path.is_file() {
            return Some(dev_path);
        }
    }

    None
}

#[cfg(desktop)]
fn open_third_party_licenses(app: &AppHandle) {
    if let Some(path) = resolve_licenses_path(app) {
        let path_str = path.to_string_lossy().into_owned();
        if let Err(err) = app.opener().open_path(path_str, None::<&str>) {
            eprintln!("[desktop-local] Failed to open third-party licenses: {err}");
        }
    } else {
        eprintln!("[desktop-local] Third-party licenses resource not found.");
    }
}

fn log_refusal(refusal: Option<Refusal>, url: &Url) {
    if !cfg!(debug_assertions) {
        return;
    }

    match refusal {
        Some(Refusal::RateLimited) => {
            eprintln!("[desktop-local] Dropped an OS browser hand-off (at most one per second).")
        }
        Some(Refusal::NotAllowed) => {
            eprintln!(
                "[desktop-local] Blocked navigation to '{}:' URL.",
                url.scheme()
            )
        }
        None => {}
    }
}

/// Exit code used when the app cannot start (see `report_startup_failure`).
const STARTUP_FAILURE_EXIT_CODE: i32 = 1;

/// Formats an actionable user-facing startup error message shown in a native error dialog
/// before exiting (so GUI launches without a terminal never fail silently).
pub fn format_startup_error_message(app_name: &str, err: &AppError) -> String {
    match err.code {
        ErrorCode::IncompatibleSchema => format!(
            "{app_name} could not open the local database because it was created or migrated by a newer version of the application.\n\nDetails: {}\n\nInstall the newer version of {app_name} to open this database.",
            err.message
        ),
        ErrorCode::Database | ErrorCode::Io => format!(
            "{app_name} could not open or initialize its local SQLite database.\n\nDetails: {}\n\nCheck that the application data directory is writable and that the database file is not locked or corrupted.",
            err.message
        ),
        _ => format!(
            "{app_name} failed to start.\n\nDetails: {}",
            err.message
        ),
    }
}

/// Formats a startup failure that has no dedicated `AppError` (menu or window creation).
fn format_unexpected_startup_error(app_name: &str, err: &dyn std::fmt::Display) -> String {
    format!("{app_name} failed to start.\n\nDetails: {err}")
}

/// Reports a startup failure in a native error dialog and exits once the user dismisses it.
///
/// `setup` runs on the main thread, and the dialog plugin's blocking API must not be called
/// there: on Linux the dialog is delivered by the main loop, so waiting for its result hangs
/// the app with no window. The callback form returns immediately; the caller then returns
/// `Ok(())` from `setup` (without creating the main window) so the event loop keeps running
/// until the dialog is dismissed.
fn report_startup_failure(app: &AppHandle, app_name: &str, message: &str) {
    eprintln!("[desktop-local] {message}");
    let handle = app.clone();
    app.dialog()
        .message(message)
        .title(format!("{app_name} — Startup Error"))
        .kind(MessageDialogKind::Error)
        .show(move |_| handle.exit(STARTUP_FAILURE_EXIT_CODE));
}

fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Opens the database, registers the shared state and creates the main window.
///
/// Returns the user-facing message for `report_startup_failure` when startup cannot continue.
fn initialize_app(
    app: &mut tauri::App,
    app_name: &str,
    single_instance_enabled: bool,
) -> Result<(), String> {
    #[cfg(not(debug_assertions))]
    validate_app_release_identity(app.config())?;

    #[cfg(desktop)]
    {
        let menu = build_app_menu(app.handle())
            .map_err(|err| format_unexpected_startup_error(app_name, &err))?;
        app.set_menu(menu)
            .map_err(|err| format_unexpected_startup_error(app_name, &err))?;
        app.on_menu_event(|app_handle, event| {
            if event.id() == THIRD_PARTY_LICENSES_MENU_ID {
                open_third_party_licenses(app_handle);
            }
        });
    }

    let describe = |err: AppError| format_startup_error_message(app_name, &err);
    let db_path = config::resolve_database_path(app.handle()).map_err(describe)?;
    let store: Arc<dyn AppStore> = Arc::new(SqliteStore::open_file(&db_path).map_err(describe)?);

    #[cfg(debug_assertions)]
    let dev_hint = dev_seed::seed_dev_user_if_empty(store.as_ref()).map_err(describe)?;
    #[cfg(not(debug_assertions))]
    let dev_hint = None;

    app.manage(AppServices {
        store,
        auth: Arc::new(AuthState::default()),
        pet_api: petstore::build_default_pet_api_client(),
        dev_hint,
        single_instance_enabled,
    });

    // Prepare the dummy hash used for unknown-email logins off the main thread, so the first
    // such attempt takes the same time as a wrong password.
    std::thread::spawn(|| {
        let _ = auth::dummy_password_hash();
    });

    let dev_url = if tauri::is_dev() {
        app.config().build.dev_url.as_ref()
    } else {
        None
    };
    let policy = Arc::new(NavigationPolicy::new(dev_url));
    let throttle = Arc::new(HandoffThrottle::default());

    let nav_handle = app.handle().clone();
    let nav_policy = Arc::clone(&policy);
    let nav_throttle = Arc::clone(&throttle);
    let popup_handle = app.handle().clone();

    let main_window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title(app_name)
        .inner_size(1280.0, 820.0)
        .min_inner_size(900.0, 600.0)
        .resizable(true)
        .center()
        .on_navigation(move |url| {
            let plan = nav_policy.plan_navigation(&nav_throttle, url, Instant::now());
            if plan.open_in_os {
                open_in_os_browser(&nav_handle, url);
            }
            log_refusal(plan.refusal, url);
            plan.load_in_webview
        })
        .on_new_window(move |url, _features| {
            let plan = policy.plan_new_window(&throttle, &url, Instant::now());
            if plan.open_in_os {
                open_in_os_browser(&popup_handle, &url);
            }
            log_refusal(plan.refusal, &url);
            if plan.navigate_main_window {
                if let Some(window) = popup_handle.get_webview_window("main") {
                    std::thread::spawn(move || {
                        let _ = window.navigate(url);
                    });
                }
            }
            new_window_response(&plan)
        })
        .build()
        .map_err(|err| format_unexpected_startup_error(app_name, &err))?;

    let _ = main_window.show();
    let _ = main_window.set_focus();

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let single_instance_enabled = config::should_enable_single_instance();
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    if single_instance_enabled {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            focus_main_window(app);
        }));
    }

    let run_result = builder
        .plugin(tauri_plugin_dialog::init())
        // External links are routed by the Rust navigation policy below, keeping the JS click
        // script disabled.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            commands::auth_status,
            commands::setup_initial_user,
            commands::login,
            commands::change_password,
            commands::logout,
            commands::list_todos,
            commands::create_todo,
            commands::toggle_todo,
            commands::update_todo_title,
            commands::delete_todo,
            commands::export_todos_json,
            commands::import_todos_json,
            commands::list_pets,
            commands::create_pet,
            commands::update_pet,
            commands::delete_pet,
            commands::get_app_info,
        ])
        .setup(move |app| {
            let app_name = app
                .config()
                .product_name
                .as_deref()
                .unwrap_or("Agent Ready App Local")
                .to_string();

            if let Err(message) = initialize_app(app, &app_name, single_instance_enabled) {
                report_startup_failure(app.handle(), &app_name, &message);
            }
            // Always `Ok`: Tauri panics when `setup` fails, and a failed startup must keep the
            // event loop alive so the error dialog can be shown and dismissed.
            Ok(())
        })
        .run(tauri::generate_context!());

    if let Err(err) = run_result {
        eprintln!("[desktop-local] Application exited with error: {err}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use serde_json::Value;

    use super::*;

    fn read_json(path: &Path) -> Value {
        let raw = std::fs::read_to_string(path)
            .unwrap_or_else(|err| panic!("failed to read {}: {err}", path.display()));
        serde_json::from_str(&raw)
            .unwrap_or_else(|err| panic!("failed to parse {}: {err}", path.display()))
    }

    #[test]
    fn capability_files_grant_no_remote_fs_dialog_opener_or_shell_access() {
        let capabilities_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut identifiers = Vec::new();

        for entry in std::fs::read_dir(&capabilities_dir).expect("capabilities directory") {
            let path = entry.expect("capability entry").path();
            let capability = read_json(&path);
            assert!(
                capability.get("remote").is_none(),
                "{} must not grant IPC access to remote pages",
                path.display()
            );
            let perms = capability["permissions"]
                .as_array()
                .expect("permissions must be an array");
            for perm in perms {
                let s = perm.as_str().unwrap_or_default();
                for forbidden in ["fs:", "dialog:", "opener:", "shell:", "http:"] {
                    assert!(
                        !s.starts_with(forbidden),
                        "{} must not grant {forbidden}* plugin permission to the WebView (found {s})",
                        path.display()
                    );
                }
            }
            assert_eq!(
                capability.get("windows"),
                Some(&serde_json::json!(["main"])),
                "{} must scope permissions strictly to the main window",
                path.display()
            );
            let mut expected_permissions =
                vec!["core:webview:allow-internal-toggle-devtools".to_string()];
            expected_permissions.extend(
                ipc_commands::APP_COMMANDS
                    .iter()
                    .map(|command| format!("allow-{}", command.replace('_', "-"))),
            );
            expected_permissions.sort();
            let mut granted_permissions: Vec<String> = perms
                .iter()
                .map(|perm| perm.as_str().unwrap_or_default().to_string())
                .collect();
            granted_permissions.sort();
            assert_eq!(
                granted_permissions,
                expected_permissions,
                "{} must grant the devtools toggle plus exactly one allow-<command> permission \
                 per entry in ipc_commands::APP_COMMANDS (order does not matter)",
                path.display()
            );
            identifiers.push(capability["identifier"].clone());
        }

        assert_eq!(identifiers, vec![serde_json::json!("default")]);
    }

    /// Command names registered in `generate_handler!`, read from this file's source.
    fn registered_handler_commands() -> Vec<String> {
        let source = include_str!("lib.rs");
        let open = ["generate_handler", "!["].concat();
        let start = source.find(&open).expect("generate_handler! invocation") + open.len();
        let end = start
            + source[start..]
                .find(']')
                .expect("end of the generate_handler! list");
        source[start..end]
            .lines()
            .map(|line| line.split("//").next().unwrap_or_default())
            .flat_map(|line| line.split(','))
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
            .map(|entry| {
                entry
                    .strip_prefix("commands::")
                    .unwrap_or_else(|| panic!("unexpected generate_handler! entry: {entry}"))
                    .to_string()
            })
            .collect()
    }

    /// Command names the frontend passes to `invoke(...)` / `invoke<T>(...)` in the IPC client
    /// boundary (the only file allowed to call `invoke`).
    fn frontend_invoked_commands() -> Vec<String> {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/lib/ipc/client.ts");
        let source = std::fs::read_to_string(&path)
            .unwrap_or_else(|err| panic!("failed to read {}: {err}", path.display()));
        let mut names = Vec::new();
        let mut rest = source.as_str();
        while let Some(pos) = rest.find("invoke") {
            rest = &rest[pos + "invoke".len()..];
            // Only call sites: `invoke(` or `invoke<`. The import and prose mention neither.
            if !rest.starts_with('(') && !rest.starts_with('<') {
                continue;
            }
            let paren = rest.find('(').expect("invoke call must have arguments");
            let argument = rest[paren + 1..].trim_start();
            let quote = argument
                .chars()
                .next()
                .filter(|c| matches!(c, '\'' | '"'))
                .expect("invoke must be called with a string-literal command name");
            let name = &argument[1..];
            let len = name.find(quote).expect("unterminated command name");
            names.push(name[..len].to_string());
            rest = &name[len..];
        }
        names
    }

    /// Sorted and de-duplicated, so the comparisons below ignore order and repeated calls.
    fn sorted(mut names: Vec<String>) -> Vec<String> {
        names.sort();
        names.dedup();
        names
    }

    #[test]
    fn ipc_command_lists_stay_in_sync() {
        let declared = sorted(
            ipc_commands::APP_COMMANDS
                .iter()
                .map(|command| command.to_string())
                .collect(),
        );
        assert!(!declared.is_empty());
        assert_eq!(
            sorted(registered_handler_commands()),
            declared,
            "generate_handler! in lib.rs and ipc_commands::APP_COMMANDS must list the same \
             commands; a command missing from APP_COMMANDS is rejected by the ACL at runtime"
        );
        assert_eq!(
            sorted(frontend_invoked_commands()),
            declared,
            "src/lib/ipc/client.ts must invoke exactly the commands in ipc_commands::APP_COMMANDS"
        );
    }

    #[test]
    fn main_thread_code_never_uses_blocking_dialogs() {
        // `setup` and the window callbacks in this file run on the main thread, where the
        // dialog plugin's blocking API hangs the app on Linux. Use the callback forms instead.
        let source = include_str!("lib.rs");
        for suffix in ["_show", "_pick_file", "_pick_folder", "_save_file"] {
            let needle = ["blocking", suffix].concat();
            assert!(
                !source.contains(&needle),
                "lib.rs must not call the dialog plugin's {needle}* API"
            );
        }
    }

    #[test]
    fn startup_error_messages_are_actionable() {
        let schema_msg = format_startup_error_message(
            "My App Local",
            &AppError::incompatible_schema("unknown version [202612990001]"),
        );
        assert!(schema_msg.contains("My App Local"));
        assert!(schema_msg.contains("newer version"));
        assert!(schema_msg.contains("202612990001"));

        let db_msg = format_startup_error_message(
            "My App Local",
            &AppError::database("file is not a database"),
        );
        assert!(db_msg.contains("local SQLite database"));
        assert!(db_msg.contains("locked or corrupted"));

        let window_msg = format_unexpected_startup_error("My App Local", &"no display");
        assert!(window_msg.contains("My App Local failed to start"));
        assert!(window_msg.contains("no display"));
    }

    #[test]
    fn bundled_spa_has_strict_script_src_csp() {
        let config = read_json(&Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json"));
        let security = &config["app"]["security"];
        let csp = security["csp"]
            .as_str()
            .expect("app.security.csp must be a policy string");

        let directives: Vec<&str> = csp.split(';').map(str::trim).collect();
        assert!(directives.contains(&"default-src 'self'"), "{csp}");
        assert!(directives.contains(&"script-src 'self'"), "{csp}");
        assert!(
            directives
                .contains(&"connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost"),
            "connect-src must remain free of external origins: {csp}"
        );
        assert!(directives.contains(&"object-src 'none'"), "{csp}");
        assert!(directives.contains(&"frame-ancestors 'none'"), "{csp}");
        assert!(!csp.contains("'unsafe-eval'"), "{csp}");
        assert!(!csp.contains('*'), "{csp}");
        assert!(security
            .get("dangerousDisableAssetCspModification")
            .is_none());
    }

    #[test]
    fn release_identity_guard_rejects_placeholder_tauri_config() {
        let raw =
            std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json"))
                .expect("tauri.conf.json should be readable");
        let mut config: tauri::Config =
            serde_json::from_str(&raw).expect("tauri.conf.json should deserialize into Config");

        if identity::is_placeholder_bundle_identifier(&config.identifier) {
            let err = validate_app_release_identity(&config)
                .expect_err("placeholder template config must be rejected for release startup");
            assert!(err.contains("apps/desktop-local/src-tauri/tauri.conf.json"));
        } else {
            validate_app_release_identity(&config)
                .expect("customized config should pass release identity validation");
        }

        config.identifier = "com.example.mutated-local".to_string();
        let err = validate_app_release_identity(&config)
            .expect_err("mutated placeholder identifier must be rejected");
        assert!(err.contains("com.example.mutated-local"));
    }

    #[test]
    fn bundles_third_party_licenses_resource() {
        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let config = read_json(&manifest_dir.join("tauri.conf.json"));
        let resources = config["bundle"]["resources"]
            .as_array()
            .expect("bundle.resources must be an array");
        assert!(
            resources
                .iter()
                .any(|entry| entry.as_str() == Some(THIRD_PARTY_LICENSES_RESOURCE)),
            "bundle.resources must include {THIRD_PARTY_LICENSES_RESOURCE}"
        );

        let licenses_path = manifest_dir.join(THIRD_PARTY_LICENSES_RESOURCE);
        let html = std::fs::read_to_string(&licenses_path)
            .unwrap_or_else(|err| panic!("failed to read {}: {err}", licenses_path.display()));
        assert!(
            html.contains("Third-Party Licenses"),
            "bundled licenses HTML should contain the notice heading"
        );
    }
}
