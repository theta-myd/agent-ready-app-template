pub const TEMPLATE_BUNDLE_IDENTIFIER_ROOT: &str = "com.example";
pub const TEMPLATE_BUNDLE_IDENTIFIER_PREFIX: &str = "com.example.";

/// Why the standalone desktop application identity is refused in a release build.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReleaseIdentityError {
    /// `identifier` in `tauri.conf.json` is empty or whitespace.
    EmptyIdentifier,
    /// `identifier` in `tauri.conf.json` still uses the RFC 2606 `com.example.*` placeholder.
    PlaceholderIdentifier(String),
}

impl std::fmt::Display for ReleaseIdentityError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::EmptyIdentifier => formatter.write_str(
                "`identifier` in apps/desktop-local/src-tauri/tauri.conf.json must not be empty.",
            ),
            Self::PlaceholderIdentifier(id) => write!(
                formatter,
                "`identifier` in apps/desktop-local/src-tauri/tauri.conf.json is set to placeholder \"{id}\" (the RFC 2606 `com.example.*` namespace is reserved for template defaults)."
            ),
        }
    }
}

impl std::error::Error for ReleaseIdentityError {}

/// Returns true when `identifier` is `com.example` or starts with `com.example.`
/// (case-insensitive).
pub fn is_placeholder_bundle_identifier(identifier: &str) -> bool {
    let trimmed = identifier.trim();
    trimmed.eq_ignore_ascii_case(TEMPLATE_BUNDLE_IDENTIFIER_ROOT)
        || trimmed
            .to_ascii_lowercase()
            .starts_with(TEMPLATE_BUNDLE_IDENTIFIER_PREFIX)
}

/// Validates that the bundle identifier has been customized away from template defaults.
pub fn validate_release_identity(identifier: &str) -> Result<(), Vec<ReleaseIdentityError>> {
    let mut errors = Vec::new();
    let trimmed = identifier.trim();
    if trimmed.is_empty() {
        errors.push(ReleaseIdentityError::EmptyIdentifier);
    } else if is_placeholder_bundle_identifier(trimmed) {
        errors.push(ReleaseIdentityError::PlaceholderIdentifier(
            trimmed.to_string(),
        ));
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

/// Formats release identity errors into an actionable multi-line message.
pub fn format_release_identity_errors(errors: &[ReleaseIdentityError]) -> String {
    let details = errors
        .iter()
        .map(|error| format!("  - {error}"))
        .collect::<Vec<_>>()
        .join("\n");

    format!(
        concat!(
            "Refusing release build with placeholder desktop-local app identity:\n",
            "{details}\n\n",
            "Why release builds refuse template defaults:\n",
            "  - Shipping the placeholder bundle identifier (com.example.*) causes separate apps\n",
            "    built from this template to share OS local data directories, SQLite databases,\n",
            "    WebView storage, and single-instance locks.\n\n",
            "How to fix before building a release installer:\n",
            "  1. Update \"identifier\" in apps/desktop-local/src-tauri/tauri.conf.json to a\n",
            "     reverse-DNS identifier under a domain you own (for example,\n",
            "     \"com.yourcompany.yourapp-local\").\n",
            "     Note: `bun run scaffold --name <slug>` keeps the \"com.example.\" prefix, so\n",
            "     you must still replace \"com.example.\" with your own domain.\n\n",
            "Debug builds (`bun run dev`, `cargo check`, `cargo test`) continue to work with the\n",
            "template defaults."
        ),
        details = details
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_template_and_empty_identifiers() {
        assert_eq!(
            validate_release_identity("com.example.agent-ready-app-local"),
            Err(vec![ReleaseIdentityError::PlaceholderIdentifier(
                "com.example.agent-ready-app-local".to_string()
            )])
        );
        assert_eq!(
            validate_release_identity("COM.EXAMPLE.MyApp-Local"),
            Err(vec![ReleaseIdentityError::PlaceholderIdentifier(
                "COM.EXAMPLE.MyApp-Local".to_string()
            )])
        );
        assert_eq!(
            validate_release_identity("   "),
            Err(vec![ReleaseIdentityError::EmptyIdentifier])
        );
    }

    #[test]
    fn accepts_custom_reverse_dns_identifiers() {
        assert_eq!(validate_release_identity("jp.acme.myapp-local"), Ok(()));
        assert_eq!(validate_release_identity("com.exampleapp.local"), Ok(()));
    }
}
