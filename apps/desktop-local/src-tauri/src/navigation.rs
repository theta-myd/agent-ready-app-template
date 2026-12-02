use std::sync::Mutex;
use std::time::{Duration, Instant};

use url::{Origin, Url};

/// Minimum spacing between OS browser hand-offs for external links.
pub const EXTERNAL_OPEN_INTERVAL: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationDecision {
    /// Load inside the main window (bundled static SPA or devUrl in debug mode).
    InWindow,
    /// External `http(s)` URL: open in the OS default browser (rate limited), never in-window.
    External,
    /// Any other scheme: neither loaded nor handed to the OS.
    Blocked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    RateLimited,
    NotAllowed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NavigationPlan {
    pub load_in_webview: bool,
    pub open_in_os: bool,
    pub refusal: Option<Refusal>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NewWindowPlan {
    pub navigate_main_window: bool,
    pub open_in_os: bool,
    pub refusal: Option<Refusal>,
}

#[derive(Debug, Default)]
pub struct HandoffThrottle {
    last_external: Mutex<Option<Instant>>,
}

impl HandoffThrottle {
    pub fn try_acquire(&self, now: Instant) -> bool {
        let Ok(mut guard) = self.last_external.lock() else {
            return false;
        };
        if let Some(prev) = *guard {
            if now.saturating_duration_since(prev) < EXTERNAL_OPEN_INTERVAL {
                return false;
            }
        }
        *guard = Some(now);
        true
    }
}

/// Bundled-asset-only navigation policy for `apps/desktop-local`.
///
/// Only Tauri's bundled app origin (`tauri://localhost`, `http(s)://tauri.localhost`) — plus
/// `devUrl` in debug builds — stays in the window. External `http(s)` links are cancelled in
/// the WebView and handed off to the OS default browser with rate limiting.
#[derive(Debug, Clone, Default)]
pub struct NavigationPolicy {
    dev_origins: Vec<Origin>,
}

impl NavigationPolicy {
    pub fn new(dev_url: Option<&Url>) -> Self {
        let dev_origins = dev_url
            .filter(|url| matches!(url.scheme(), "http" | "https"))
            .map(Url::origin)
            .into_iter()
            .collect();
        Self { dev_origins }
    }

    pub fn is_bundled_origin(&self, url: &Url) -> bool {
        match url.scheme() {
            "tauri" => url
                .host_str()
                .is_some_and(|host| host.eq_ignore_ascii_case("localhost")),
            "http" | "https" => {
                let is_tauri_localhost = url
                    .host_str()
                    .is_some_and(|host| host.eq_ignore_ascii_case("tauri.localhost"))
                    && url.port().is_none();
                is_tauri_localhost || self.dev_origins.contains(&url.origin())
            }
            _ => false,
        }
    }

    pub fn decide(&self, url: &Url) -> NavigationDecision {
        if self.is_bundled_origin(url) {
            return NavigationDecision::InWindow;
        }
        if matches!(url.as_str(), "about:blank" | "about:srcdoc") {
            return NavigationDecision::InWindow;
        }
        if url.scheme() == "blob" {
            if let Ok(inner) = Url::parse(url.path()) {
                if self.is_bundled_origin(&inner) {
                    return NavigationDecision::InWindow;
                }
            }
            return NavigationDecision::Blocked;
        }
        if matches!(url.scheme(), "http" | "https") && url.host_str().is_some() {
            return NavigationDecision::External;
        }
        NavigationDecision::Blocked
    }

    pub fn plan_navigation(
        &self,
        throttle: &HandoffThrottle,
        url: &Url,
        now: Instant,
    ) -> NavigationPlan {
        match self.decide(url) {
            NavigationDecision::InWindow => NavigationPlan {
                load_in_webview: true,
                open_in_os: false,
                refusal: None,
            },
            NavigationDecision::External => {
                if throttle.try_acquire(now) {
                    NavigationPlan {
                        load_in_webview: false,
                        open_in_os: true,
                        refusal: None,
                    }
                } else {
                    NavigationPlan {
                        load_in_webview: false,
                        open_in_os: false,
                        refusal: Some(Refusal::RateLimited),
                    }
                }
            }
            NavigationDecision::Blocked => NavigationPlan {
                load_in_webview: false,
                open_in_os: false,
                refusal: Some(Refusal::NotAllowed),
            },
        }
    }

    pub fn plan_new_window(
        &self,
        throttle: &HandoffThrottle,
        url: &Url,
        now: Instant,
    ) -> NewWindowPlan {
        match self.decide(url) {
            NavigationDecision::InWindow if self.is_bundled_origin(url) => NewWindowPlan {
                navigate_main_window: true,
                open_in_os: false,
                refusal: None,
            },
            NavigationDecision::External => {
                if throttle.try_acquire(now) {
                    NewWindowPlan {
                        navigate_main_window: false,
                        open_in_os: true,
                        refusal: None,
                    }
                } else {
                    NewWindowPlan {
                        navigate_main_window: false,
                        open_in_os: false,
                        refusal: Some(Refusal::RateLimited),
                    }
                }
            }
            _ => NewWindowPlan {
                navigate_main_window: false,
                open_in_os: false,
                refusal: Some(Refusal::NotAllowed),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_bundled_origins_and_hands_off_external_http_links() {
        let dev = Url::parse("http://localhost:5174").unwrap();
        let policy = NavigationPolicy::new(Some(&dev));
        let throttle = HandoffThrottle::default();
        let t0 = Instant::now();

        for internal in [
            "tauri://localhost/todos",
            "http://tauri.localhost/login",
            "https://tauri.localhost/licenses",
            "http://localhost:5174/todos",
            "about:blank",
        ] {
            let url = Url::parse(internal).unwrap();
            let plan = policy.plan_navigation(&throttle, &url, t0);
            assert!(plan.load_in_webview, "{internal}");
            assert!(!plan.open_in_os, "{internal}");
        }

        let ext = Url::parse("https://github.com/theta-mynd/agent-ready-app-template").unwrap();
        let first = policy.plan_navigation(&throttle, &ext, t0);
        assert!(!first.load_in_webview);
        assert!(first.open_in_os);

        // Rate-limited within 1s.
        let second = policy.plan_navigation(&throttle, &ext, t0 + Duration::from_millis(200));
        assert!(!second.load_in_webview);
        assert!(!second.open_in_os);
        assert_eq!(second.refusal, Some(Refusal::RateLimited));

        // Allowed again after 1s.
        let third = policy.plan_navigation(&throttle, &ext, t0 + EXTERNAL_OPEN_INTERVAL);
        assert!(third.open_in_os);

        // Other schemes are blocked completely.
        for blocked in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "mailto:a@b.com",
        ] {
            let url = Url::parse(blocked).unwrap();
            let plan = policy.plan_navigation(&throttle, &url, t0 + Duration::from_secs(5));
            assert!(!plan.load_in_webview, "{blocked}");
            assert!(!plan.open_in_os, "{blocked}");
            assert_eq!(plan.refusal, Some(Refusal::NotAllowed), "{blocked}");
        }
    }
}
