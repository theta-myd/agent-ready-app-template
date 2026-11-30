use std::path::Path;

use serde_json::Value;

const TEMPLATE_BUNDLE_IDENTIFIER_ROOT: &str = "com.example";
const TEMPLATE_BUNDLE_IDENTIFIER_PREFIX: &str = "com.example.";
const TEMPLATE_DEEP_LINK_SCHEME: &str = "agentreadyapp";

fn main() {
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=src/config.rs");

    if std::env::var("PROFILE").as_deref() == Ok("release") {
        enforce_release_identity();
    }

    tauri_build::build();
}

fn enforce_release_identity() {
    let manifest_dir =
        std::env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR must be set by Cargo");
    let manifest_path = Path::new(&manifest_dir);

    let tauri_conf_path = manifest_path.join("tauri.conf.json");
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

    let config_rs_path = manifest_path.join("src").join("config.rs");
    let config_rs_raw = std::fs::read_to_string(&config_rs_path).unwrap_or_else(|err| {
        panic!(
            "Failed to read {} during release identity check: {err}",
            config_rs_path.display()
        )
    });

    let identifier = tauri_conf
        .get("identifier")
        .and_then(Value::as_str)
        .unwrap_or("");
    let config_schemes = extract_deep_link_schemes(
        tauri_conf
            .get("plugins")
            .and_then(|plugins| plugins.get("deep-link")),
    );
    let code_scheme = extract_code_deep_link_scheme(&config_rs_raw);

    let errors = collect_identity_errors(identifier, &config_schemes, code_scheme.as_deref());
    if !errors.is_empty() {
        let details = errors
            .iter()
            .map(|error| format!("  - {error}"))
            .collect::<Vec<_>>()
            .join("\n");

        panic!(
            concat!(
                "\nRefusing release build with placeholder or mismatched desktop app identity:\n",
                "{details}\n\n",
                "Why release builds refuse template defaults:\n",
                "  - Shipping the placeholder bundle identifier (com.example.*) causes separate apps\n",
                "    built from this template to share OS WebView data directories, local storage,\n",
                "    and single-instance locks.\n",
                "  - Shipping the placeholder deep-link scheme (agentreadyapp) causes OS URL scheme\n",
                "    collisions so OAuth callbacks can be routed to the wrong application.\n\n",
                "How to fix before building a release installer:\n",
                "  1. Update \"identifier\" in apps/desktop/src-tauri/tauri.conf.json to a reverse-DNS\n",
                "     identifier under a domain you own (for example, \"com.yourcompany.yourapp\").\n",
                "     Note: `bun run init --name <slug>` keeps the \"com.example.\" prefix, so you\n",
                "     must still replace \"com.example.\" with your own domain.\n",
                "  2. Update \"plugins.deep-link.desktop.schemes\" in apps/desktop/src-tauri/tauri.conf.json\n",
                "     AND `DEEP_LINK_SCHEME` in apps/desktop/src-tauri/src/config.rs to the same\n",
                "     application-specific URI scheme (for example, \"yourapp\").\n\n",
                "Debug builds (`bun run dev`, `cargo check`, `cargo test`) continue to work with the\n",
                "template defaults.\n"
            ),
            details = details
        );
    }
}

fn is_placeholder_identifier(identifier: &str) -> bool {
    let trimmed = identifier.trim();
    trimmed.eq_ignore_ascii_case(TEMPLATE_BUNDLE_IDENTIFIER_ROOT)
        || trimmed
            .to_ascii_lowercase()
            .starts_with(TEMPLATE_BUNDLE_IDENTIFIER_PREFIX)
}

fn extract_deep_link_schemes(deep_link_config: Option<&Value>) -> Vec<String> {
    let Some(desktop) = deep_link_config.and_then(|cfg| cfg.get("desktop")) else {
        return Vec::new();
    };

    let mut schemes = Vec::new();
    match desktop {
        Value::Object(_) => collect_schemes_from_entry(desktop, &mut schemes),
        Value::Array(entries) => {
            for entry in entries {
                collect_schemes_from_entry(entry, &mut schemes);
            }
        }
        _ => {}
    }
    schemes
}

fn collect_schemes_from_entry(entry: &Value, out: &mut Vec<String>) {
    let Some(raw_schemes) = entry.get("schemes") else {
        return;
    };

    match raw_schemes {
        Value::String(scheme) => out.push(scheme.clone()),
        Value::Array(items) => {
            for item in items {
                if let Some(scheme) = item.as_str() {
                    out.push(scheme.to_string());
                }
            }
        }
        _ => {}
    }
}

fn extract_code_deep_link_scheme(config_src: &str) -> Option<String> {
    let stripped: String = config_src
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");

    let marker = "const DEEP_LINK_SCHEME";
    let mut search = stripped.as_str();
    while let Some(idx) = search.find(marker) {
        let after_marker = &search[idx + marker.len()..];
        if after_marker
            .chars()
            .next()
            .is_some_and(|ch| ch.is_ascii_alphanumeric() || ch == '_')
        {
            search = after_marker;
            continue;
        }
        let (_, after_eq) = after_marker.split_once('=')?;
        let after_quote = after_eq.trim_start().strip_prefix('"')?;
        let (value, _) = after_quote.split_once('"')?;
        return Some(value.to_string());
    }
    None
}

fn collect_identity_errors(
    identifier: &str,
    config_schemes: &[String],
    code_scheme: Option<&str>,
) -> Vec<String> {
    let mut errors = Vec::new();

    let trimmed_id = identifier.trim();
    if trimmed_id.is_empty() {
        errors.push(
            "`identifier` in apps/desktop/src-tauri/tauri.conf.json must not be empty.".to_string(),
        );
    } else if is_placeholder_identifier(trimmed_id) {
        errors.push(format!(
            "`identifier` in apps/desktop/src-tauri/tauri.conf.json is set to placeholder \"{trimmed_id}\" (the RFC 2606 `com.example.*` namespace is reserved for template defaults)."
        ));
    }

    let trimmed_code_scheme = match code_scheme {
        None => {
            errors.push(
                "Could not find `DEEP_LINK_SCHEME` string literal in apps/desktop/src-tauri/src/config.rs."
                    .to_string(),
            );
            None
        }
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                errors.push(
                    "`DEEP_LINK_SCHEME` in apps/desktop/src-tauri/src/config.rs must not be empty."
                        .to_string(),
                );
                None
            } else {
                Some(trimmed)
            }
        }
    };

    if config_schemes.is_empty() || config_schemes.iter().any(|scheme| scheme.trim().is_empty()) {
        errors.push(
            "`plugins.deep-link.desktop.schemes` in apps/desktop/src-tauri/tauri.conf.json must list at least one non-empty scheme."
                .to_string(),
        );
    }

    let config_placeholder = config_schemes
        .iter()
        .map(String::as_str)
        .map(str::trim)
        .find(|scheme| scheme.eq_ignore_ascii_case(TEMPLATE_DEEP_LINK_SCHEME));
    let code_placeholder =
        trimmed_code_scheme.filter(|scheme| scheme.eq_ignore_ascii_case(TEMPLATE_DEEP_LINK_SCHEME));

    if let Some(placeholder) = config_placeholder.or(code_placeholder) {
        errors.push(format!(
            "Deep-link scheme \"{placeholder}\" is still set to the template placeholder (`{TEMPLATE_DEEP_LINK_SCHEME}`); update both apps/desktop/src-tauri/tauri.conf.json and apps/desktop/src-tauri/src/config.rs."
        ));
    }

    let non_empty_config: Vec<&str> = config_schemes
        .iter()
        .map(String::as_str)
        .map(str::trim)
        .filter(|scheme| !scheme.is_empty())
        .collect();

    if let Some(code) = trimmed_code_scheme {
        if !non_empty_config.is_empty()
            && !non_empty_config
                .iter()
                .any(|scheme| scheme.eq_ignore_ascii_case(code))
        {
            errors.push(format!(
                "`DEEP_LINK_SCHEME` (\"{code}\") in apps/desktop/src-tauri/src/config.rs does not match `plugins.deep-link.desktop.schemes` ({non_empty_config:?}) in apps/desktop/src-tauri/tauri.conf.json."
            ));
        }
    }

    errors
}
