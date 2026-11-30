use url::Url;

pub const DEFAULT_DEV_URL: &str = "http://localhost:5173";
pub const APP_URL_ENV: &str = "APP_URL";
pub const COGNITO_DOMAIN_ENV: &str = "COGNITO_DOMAIN";
pub const MICROSOFT_AUTHORITY_ENV: &str = "MICROSOFT_AUTHORITY";
pub const DEEP_LINK_SCHEME: &str = "agentreadyapp";

const GOOGLE_OAUTH_HOSTS: &[&str] = &["accounts.google.com", "oauth2.googleapis.com"];
const MICROSOFT_OAUTH_HOSTS: &[&str] = &[
    "login.microsoftonline.com",
    "login.live.com",
    "login.microsoft.com",
];

/// Parses and validates the target web application URL (`http` or `https` with a host).
pub fn parse_allowed_app_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Target application URL must not be empty.".to_string());
    }

    let url = Url::parse(trimmed).map_err(|err| format!("Invalid application URL: {err}"))?;
    match url.scheme() {
        "http" | "https" => {}
        scheme => {
            return Err(format!(
                "Unsupported application URL scheme '{scheme}'; expected http or https."
            ));
        }
    }

    if url.host_str().is_none() {
        return Err("Target application URL must include a host.".to_string());
    }

    Ok(url)
}

/// Resolves the target web app URL from runtime env, compile-time env, or dev default.
pub fn resolve_app_url() -> Option<Url> {
    if let Ok(runtime_url) = std::env::var(APP_URL_ENV) {
        if let Ok(parsed) = parse_allowed_app_url(&runtime_url) {
            return Some(parsed);
        }
    }

    if let Some(compile_time_url) = option_env!("APP_URL") {
        if let Ok(parsed) = parse_allowed_app_url(compile_time_url) {
            return Some(parsed);
        }
    }

    if cfg!(debug_assertions) {
        return Url::parse(DEFAULT_DEV_URL).ok();
    }

    None
}

/// Parses and normalizes an optional Cognito domain (bare hostname or `https://` origin).
pub fn parse_cognito_domain(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };

    let url = Url::parse(&candidate).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }

    let host = url.host_str()?.to_ascii_lowercase();
    if host.ends_with('.')
        || host.contains("change_me")
        || host.starts_with("your-cognito")
        || !host.contains('.')
    {
        return None;
    }

    Some(host)
}

/// Resolves an optional custom Cognito Managed Login domain from runtime or compile-time env.
pub fn resolve_cognito_domain() -> Option<String> {
    if let Ok(runtime_domain) = std::env::var(COGNITO_DOMAIN_ENV) {
        if let Some(parsed) = parse_cognito_domain(&runtime_domain) {
            return Some(parsed);
        }
    }

    if let Some(compile_time_domain) = option_env!("COGNITO_DOMAIN") {
        if let Some(parsed) = parse_cognito_domain(compile_time_domain) {
            return Some(parsed);
        }
    }

    None
}

/// Parses and normalizes an optional Microsoft Entra ID authority (`https://` origin or bare host).
pub fn parse_microsoft_authority_host(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };

    let url = Url::parse(&candidate).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }

    let host = url.host_str()?.to_ascii_lowercase();
    if host.ends_with('.')
        || host.contains("change_me")
        || host.starts_with("your-microsoft")
        || host.starts_with("your-entra")
        || host.starts_with("your-tenant")
        || !host.contains('.')
    {
        return None;
    }

    Some(host)
}

/// Resolves an optional custom Microsoft Entra ID authority host from runtime or compile-time env.
pub fn resolve_microsoft_authority_host() -> Option<String> {
    if let Ok(runtime_authority) = std::env::var(MICROSOFT_AUTHORITY_ENV) {
        if let Some(parsed) = parse_microsoft_authority_host(&runtime_authority) {
            return Some(parsed);
        }
    }

    if let Some(compile_time_authority) = option_env!("MICROSOFT_AUTHORITY") {
        if let Some(parsed) = parse_microsoft_authority_host(compile_time_authority) {
            return Some(parsed);
        }
    }

    None
}

fn is_valid_dns_label(label: &str) -> bool {
    !label.is_empty()
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// Matches AWS Cognito default Managed Login domains: `<prefix>.auth.<region>.amazoncognito.com`.
fn is_cognito_managed_login_host(host: &str) -> bool {
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() != 5 {
        return false;
    }

    let [prefix, auth, region, cognito, tld] =
        [labels[0], labels[1], labels[2], labels[3], labels[4]];

    auth == "auth"
        && cognito == "amazoncognito"
        && tld == "com"
        && is_valid_dns_label(prefix)
        && is_valid_dns_label(region)
        && region.contains('-')
}

/// Returns true when the URL targets Google OAuth endpoints blocked inside embedded WebViews.
pub fn is_google_oauth_url(url: &Url) -> bool {
    if url.scheme() != "https" || url.port().is_some() {
        return false;
    }

    matches!(
        url.host_str().map(str::to_ascii_lowercase).as_deref(),
        Some(host) if GOOGLE_OAUTH_HOSTS.contains(&host)
    )
}

/// Returns true when the URL targets Amazon Cognito Managed Login (default domain or custom domain).
pub fn is_cognito_oauth_url_with_domain(url: &Url, custom_domain: Option<&str>) -> bool {
    if url.scheme() != "https" || url.port().is_some() {
        return false;
    }

    let Some(host) = url.host_str().map(str::to_ascii_lowercase) else {
        return false;
    };

    if is_cognito_managed_login_host(&host) {
        return true;
    }

    if let Some(allowed_custom) = custom_domain.and_then(parse_cognito_domain) {
        return host == allowed_custom;
    }

    false
}

/// Returns true when the URL targets Amazon Cognito Managed Login using env-configured `COGNITO_DOMAIN`.
pub fn is_cognito_oauth_url(url: &Url) -> bool {
    is_cognito_oauth_url_with_domain(url, resolve_cognito_domain().as_deref())
}

/// Returns true when the URL targets Microsoft Entra ID (standard Workforce hosts or custom authority).
pub fn is_microsoft_oauth_url_with_authority(url: &Url, custom_authority: Option<&str>) -> bool {
    if url.scheme() != "https" || url.port().is_some() {
        return false;
    }

    let Some(host) = url.host_str().map(str::to_ascii_lowercase) else {
        return false;
    };

    if MICROSOFT_OAUTH_HOSTS.contains(&host.as_str()) {
        return true;
    }

    if let Some(allowed_custom) = custom_authority.and_then(parse_microsoft_authority_host) {
        return host == allowed_custom;
    }

    false
}

/// Returns true when the URL targets Microsoft Entra ID using env-configured `MICROSOFT_AUTHORITY`.
pub fn is_microsoft_oauth_url(url: &Url) -> bool {
    is_microsoft_oauth_url_with_authority(url, resolve_microsoft_authority_host().as_deref())
}

/// Returns true when the URL targets an external OAuth provider (Google, Cognito, or Microsoft)
/// that should open in the OS browser instead of the embedded WebView.
pub fn is_external_oauth_url_with_domains(
    url: &Url,
    custom_cognito_domain: Option<&str>,
    custom_microsoft_authority: Option<&str>,
) -> bool {
    is_google_oauth_url(url)
        || is_cognito_oauth_url_with_domain(url, custom_cognito_domain)
        || is_microsoft_oauth_url_with_authority(url, custom_microsoft_authority)
}

/// Returns true when the URL targets an external OAuth provider (Google, Cognito, or default Microsoft).
pub fn is_external_oauth_url_with_domain(url: &Url, custom_cognito_domain: Option<&str>) -> bool {
    is_external_oauth_url_with_domains(url, custom_cognito_domain, None)
}

/// Returns true when the URL targets an external OAuth provider (Google, Cognito, or Microsoft).
pub fn is_external_oauth_url(url: &Url) -> bool {
    is_external_oauth_url_with_domains(
        url,
        resolve_cognito_domain().as_deref(),
        resolve_microsoft_authority_host().as_deref(),
    )
}

/// Returns true for URLs allowed to launch in the OS browser for OAuth sign-in.
pub fn is_allowed_external_oauth_url_with_domains(
    url: &Url,
    custom_cognito_domain: Option<&str>,
    custom_microsoft_authority: Option<&str>,
) -> bool {
    if is_external_oauth_url_with_domains(url, custom_cognito_domain, custom_microsoft_authority) {
        return true;
    }

    matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some()
        && url.path().starts_with("/api/auth/")
}

/// Returns true for URLs allowed to launch in the OS browser for OAuth sign-in.
pub fn is_allowed_external_oauth_url_with_domain(
    url: &Url,
    custom_cognito_domain: Option<&str>,
) -> bool {
    is_allowed_external_oauth_url_with_domains(url, custom_cognito_domain, None)
}

/// Returns true for URLs allowed to launch in the OS browser for OAuth sign-in.
pub fn is_allowed_external_oauth_url(url: &Url) -> bool {
    is_allowed_external_oauth_url_with_domains(
        url,
        resolve_cognito_domain().as_deref(),
        resolve_microsoft_authority_host().as_deref(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_localhost_and_cloud_run_urls() {
        let dev = parse_allowed_app_url("  http://localhost:5173  ").expect("dev URL should parse");
        assert_eq!(dev.as_str(), "http://localhost:5173/");

        let prod = parse_allowed_app_url("https://agent-ready-app-abc.a.run.app")
            .expect("Cloud Run URL should parse");
        assert_eq!(prod.scheme(), "https");
        assert_eq!(prod.host_str(), Some("agent-ready-app-abc.a.run.app"));
    }

    #[test]
    fn rejects_invalid_app_urls() {
        assert!(parse_allowed_app_url("").is_err());
        assert!(parse_allowed_app_url("ftp://example.com").is_err());
        assert!(parse_allowed_app_url("javascript:alert(1)").is_err());
        assert!(parse_allowed_app_url("not-a-url").is_err());
    }

    #[test]
    fn identifies_google_oauth_urls_strictly() {
        let auth = Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap();
        let token = Url::parse("https://oauth2.googleapis.com/token").unwrap();
        let spoofed = Url::parse("https://accounts.google.com.evil.example/auth").unwrap();
        let insecure = Url::parse("http://accounts.google.com/o/oauth2/v2/auth").unwrap();
        let local_app = Url::parse("http://localhost:5173/login").unwrap();

        assert!(is_google_oauth_url(&auth));
        assert!(is_google_oauth_url(&token));
        assert!(!is_google_oauth_url(&spoofed));
        assert!(!is_google_oauth_url(&insecure));
        assert!(!is_google_oauth_url(&local_app));
    }

    #[test]
    fn identifies_cognito_managed_login_urls_strictly() {
        let tokyo = Url::parse(
            "https://my-app-123456.auth.ap-northeast-1.amazoncognito.com/oauth2/authorize",
        )
        .unwrap();
        let virginia =
            Url::parse("https://demo.auth.us-east-1.amazoncognito.com/login?client_id=abc")
                .unwrap();
        let insecure =
            Url::parse("http://demo.auth.ap-northeast-1.amazoncognito.com/oauth2/authorize")
                .unwrap();
        let custom_port =
            Url::parse("https://demo.auth.ap-northeast-1.amazoncognito.com:8443/oauth2/authorize")
                .unwrap();
        let spoofed_suffix = Url::parse(
            "https://demo.auth.ap-northeast-1.amazoncognito.com.evil.example/oauth2/authorize",
        )
        .unwrap();
        let spoofed_subdomain =
            Url::parse("https://evil.demo.auth.ap-northeast-1.amazoncognito.com/oauth2/authorize")
                .unwrap();
        let missing_prefix =
            Url::parse("https://auth.ap-northeast-1.amazoncognito.com/oauth2/authorize").unwrap();
        let trailing_dot =
            Url::parse("https://demo.auth.ap-northeast-1.amazoncognito.com./oauth2/authorize")
                .unwrap();

        assert!(is_cognito_oauth_url_with_domain(&tokyo, None));
        assert!(is_cognito_oauth_url_with_domain(&virginia, None));
        assert!(!is_cognito_oauth_url_with_domain(&insecure, None));
        assert!(!is_cognito_oauth_url_with_domain(&custom_port, None));
        assert!(!is_cognito_oauth_url_with_domain(&spoofed_suffix, None));
        assert!(!is_cognito_oauth_url_with_domain(&spoofed_subdomain, None));
        assert!(!is_cognito_oauth_url_with_domain(&missing_prefix, None));
        assert!(!is_cognito_oauth_url_with_domain(&trailing_dot, None));
    }

    #[test]
    fn identifies_custom_cognito_domain_and_rejects_invalid_domains() {
        let custom_url = Url::parse("https://auth.example.com/oauth2/authorize").unwrap();
        let other_subdomain = Url::parse("https://evil.auth.example.com/oauth2/authorize").unwrap();
        let insecure = Url::parse("http://auth.example.com/oauth2/authorize").unwrap();

        assert!(is_cognito_oauth_url_with_domain(
            &custom_url,
            Some("auth.example.com")
        ));
        assert!(is_cognito_oauth_url_with_domain(
            &custom_url,
            Some("https://AUTH.EXAMPLE.COM/")
        ));
        assert!(!is_cognito_oauth_url_with_domain(
            &other_subdomain,
            Some("auth.example.com")
        ));
        assert!(!is_cognito_oauth_url_with_domain(
            &insecure,
            Some("auth.example.com")
        ));
        assert!(!is_cognito_oauth_url_with_domain(&custom_url, None));

        assert_eq!(parse_cognito_domain(""), None);
        assert_eq!(parse_cognito_domain("http://auth.example.com"), None);
        assert_eq!(
            parse_cognito_domain("https://auth.example.com/oauth2"),
            None
        );
        assert_eq!(
            parse_cognito_domain("your-cognito-domain.auth.ap-northeast-1.amazoncognito.com"),
            None
        );
        assert_eq!(
            parse_cognito_domain("https://auth.example.com/"),
            Some("auth.example.com".to_string())
        );
    }

    #[test]
    fn identifies_microsoft_oauth_urls_and_custom_authority_strictly() {
        let workforce = Url::parse(
            "https://login.microsoftonline.com/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/oauth2/v2.0/authorize",
        )
        .unwrap();
        let live = Url::parse("https://login.live.com/oauth20_authorize.srf").unwrap();
        let ms = Url::parse("https://login.microsoft.com/common/oauth2/v2.0/authorize").unwrap();
        let insecure =
            Url::parse("http://login.microsoftonline.com/common/oauth2/v2.0/authorize").unwrap();
        let custom_port =
            Url::parse("https://login.microsoftonline.com:8443/common/oauth2/v2.0/authorize")
                .unwrap();
        let spoofed = Url::parse(
            "https://login.microsoftonline.com.evil.example/common/oauth2/v2.0/authorize",
        )
        .unwrap();
        let custom_ciam =
            Url::parse("https://contoso.ciamlogin.com/tenant/oauth2/v2.0/authorize").unwrap();
        let other_ciam =
            Url::parse("https://evil.contoso.ciamlogin.com/tenant/oauth2/v2.0/authorize").unwrap();

        assert!(is_microsoft_oauth_url_with_authority(&workforce, None));
        assert!(is_microsoft_oauth_url_with_authority(&live, None));
        assert!(is_microsoft_oauth_url_with_authority(&ms, None));
        assert!(!is_microsoft_oauth_url_with_authority(&insecure, None));
        assert!(!is_microsoft_oauth_url_with_authority(&custom_port, None));
        assert!(!is_microsoft_oauth_url_with_authority(&spoofed, None));
        assert!(!is_microsoft_oauth_url_with_authority(&custom_ciam, None));

        assert!(is_microsoft_oauth_url_with_authority(
            &custom_ciam,
            Some("https://CONTOSO.CIAMLOGIN.COM/")
        ));
        assert!(!is_microsoft_oauth_url_with_authority(
            &other_ciam,
            Some("https://contoso.ciamlogin.com")
        ));

        assert_eq!(parse_microsoft_authority_host(""), None);
        assert_eq!(
            parse_microsoft_authority_host("http://contoso.ciamlogin.com"),
            None
        );
        assert_eq!(
            parse_microsoft_authority_host("https://contoso.ciamlogin.com/tenant"),
            None
        );
        assert_eq!(
            parse_microsoft_authority_host("https://your-tenant.ciamlogin.com"),
            None
        );
        assert_eq!(
            parse_microsoft_authority_host("https://contoso.ciamlogin.com/"),
            Some("contoso.ciamlogin.com".to_string())
        );
    }

    #[test]
    fn validates_external_oauth_launch_urls() {
        let better_auth = Url::parse("https://agent-ready-app.a.run.app/api/auth/sign-in/social")
            .expect("Better Auth URL should parse");
        let cognito =
            Url::parse("https://my-app.auth.ap-northeast-1.amazoncognito.com/oauth2/authorize")
                .unwrap();
        let custom_cognito = Url::parse("https://auth.example.com/oauth2/authorize").unwrap();
        let microsoft =
            Url::parse("https://login.microsoftonline.com/tenant/oauth2/v2.0/authorize").unwrap();
        let custom_microsoft =
            Url::parse("https://contoso.ciamlogin.com/tenant/oauth2/v2.0/authorize").unwrap();
        let arbitrary = Url::parse("https://example.com/evil").unwrap();

        assert!(is_allowed_external_oauth_url(&better_auth));
        assert!(is_allowed_external_oauth_url(&cognito));
        assert!(is_allowed_external_oauth_url(&microsoft));
        assert!(is_allowed_external_oauth_url_with_domain(
            &custom_cognito,
            Some("auth.example.com")
        ));
        assert!(!is_allowed_external_oauth_url_with_domain(
            &custom_cognito,
            None
        ));
        assert!(is_allowed_external_oauth_url_with_domains(
            &custom_microsoft,
            None,
            Some("https://contoso.ciamlogin.com")
        ));
        assert!(!is_allowed_external_oauth_url_with_domains(
            &custom_microsoft,
            None,
            None
        ));
        assert!(!is_allowed_external_oauth_url(&arbitrary));
    }
}
