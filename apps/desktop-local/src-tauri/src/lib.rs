pub mod auth;
pub mod commands;
pub mod config;
pub mod db;
#[cfg(debug_assertions)]
pub mod dev_seed;
pub mod dto;
pub mod error;
pub mod identity;
pub mod json_io;
pub mod navigation;
pub mod repo;

#[cfg(desktop)]
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use auth::AuthState;
use commands::AppServices;
use db::SqliteStore;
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

fn focus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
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

    builder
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
            commands::get_app_info,
        ])
        .setup(move |app| {
            #[cfg(not(debug_assertions))]
            if let Err(message) = validate_app_release_identity(app.config()) {
                eprintln!("[desktop-local] {message}");
                return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, message).into());
            }

            #[cfg(desktop)]
            {
                let menu = build_app_menu(app.handle())?;
                app.set_menu(menu)?;
                app.on_menu_event(|app_handle, event| {
                    if event.id() == THIRD_PARTY_LICENSES_MENU_ID {
                        open_third_party_licenses(app_handle);
                    }
                });
            }

            let db_path = config::resolve_database_path(app.handle())?;
            let store: Arc<dyn AppStore> = Arc::new(SqliteStore::open_file(&db_path)?);

            #[cfg(debug_assertions)]
            let dev_hint = dev_seed::seed_dev_user_if_empty(store.as_ref())?;
            #[cfg(not(debug_assertions))]
            let dev_hint = None;

            app.manage(AppServices {
                store,
                auth: Arc::new(AuthState::default()),
                dev_hint,
                single_instance_enabled,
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

            let main_window =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("Agent Ready App Local")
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
                    .build()?;

            let _ = main_window.show();
            let _ = main_window.set_focus();

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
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
                capability.get("permissions"),
                Some(&serde_json::json!([
                    "core:webview:allow-internal-toggle-devtools"
                ])),
                "{}",
                path.display()
            );
            identifiers.push(capability["identifier"].clone());
        }

        assert_eq!(identifiers, vec![serde_json::json!("default")]);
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
