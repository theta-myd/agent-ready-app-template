use std::path::Path;

use serde_json::Value;

#[path = "src/identity.rs"]
mod identity;
#[path = "src/ipc_commands.rs"]
mod ipc_commands;

fn main() {
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=src/identity.rs");
    println!("cargo:rerun-if-changed=src/ipc_commands.rs");
    println!("cargo:rerun-if-changed=migrations");

    if std::env::var("PROFILE").as_deref() == Ok("release") {
        enforce_release_identity();
    }

    // Explicit app command manifest so Tauri v2 scopes every IPC command to windows that grant
    // the matching `allow-<command>` permission in `capabilities/default.json` (`main` only).
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(ipc_commands::APP_COMMANDS)),
    )
    .expect("failed to run tauri-build");
}

fn enforce_release_identity() {
    let manifest_dir =
        std::env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR must be set by Cargo");
    let tauri_conf_path = Path::new(&manifest_dir).join("tauri.conf.json");
    let tauri_conf_raw = std::fs::read_to_string(&tauri_conf_path).unwrap_or_else(|err| {
        panic!(
            "Failed to read {} during release identity check: {err}",
            tauri_conf_path.display()
        )
    });
    let tauri_conf: Value = serde_json::from_str(&tauri_conf_raw).unwrap_or_else(|err| {
        panic!(
            "Failed to parse {} during release identity check: {err}",
            tauri_conf_path.display()
        )
    });

    let identifier = tauri_conf
        .get("identifier")
        .and_then(Value::as_str)
        .unwrap_or("");

    if let Err(errors) = identity::validate_release_identity(identifier) {
        panic!("\n{}\n", identity::format_release_identity_errors(&errors));
    }
}
