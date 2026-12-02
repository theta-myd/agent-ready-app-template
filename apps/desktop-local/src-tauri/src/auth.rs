use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use argon2::password_hash::rand_core::OsRng;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::{Algorithm, Argon2, Params, Version};

use crate::dto::UserProfile;
use crate::error::{AppError, AppResult};

pub const MIN_PASSWORD_LENGTH: usize = 8;
pub const MAX_PASSWORD_LENGTH: usize = 128;
pub const MAX_EMAIL_LENGTH: usize = 254;
pub const MAX_DISPLAY_NAME_LENGTH: usize = 80;

/// Failed-login throttling parameters (per-process in-memory limiter).
pub const MAX_FAILED_ATTEMPTS: u32 = 5;
pub const FAILURE_WINDOW: Duration = Duration::from_secs(60);
pub const LOCKOUT_DURATION: Duration = Duration::from_secs(30);

static DUMMY_PASSWORD_HASH: OnceLock<String> = OnceLock::new();

fn argon2_instance() -> Argon2<'static> {
    Argon2::new(Algorithm::Argon2id, Version::V0x13, Params::DEFAULT)
}

/// Returns a valid Argon2id PHC dummy hash generated once per process so unknown-email
/// login attempts execute the same Argon2id verification work as wrong-password attempts.
/// Startup prepares it on a background thread; call it only from blocking-safe contexts.
pub fn dummy_password_hash() -> &'static str {
    DUMMY_PASSWORD_HASH.get_or_init(|| {
        hash_password("dummy-timing-equalization-secret")
            .expect("Argon2id dummy hash generation must succeed")
    })
}

/// Hashes a password with OWASP-recommended Argon2id (`Version::V0x13`, `Params::DEFAULT`,
/// fresh 16-byte CSPRNG salt) and returns a standard PHC string (`$argon2id$v=19$...`).
pub fn hash_password(password: &str) -> AppResult<String> {
    let salt = SaltString::generate(&mut OsRng);
    argon2_instance()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|err| AppError::internal(format!("Failed to hash password: {err}")))
}

/// Verifies a plaintext password against a stored PHC Argon2id hash.
pub fn verify_password(password: &str, phc_hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(phc_hash) else {
        return false;
    };
    argon2_instance()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

pub fn validate_email(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_EMAIL_LENGTH {
        return Err(AppError::validation("Enter a valid email address."));
    }
    let Some((local, domain)) = trimmed.split_once('@') else {
        return Err(AppError::validation("Enter a valid email address."));
    };
    if local.is_empty()
        || domain.is_empty()
        || domain.contains('@')
        || !domain.contains('.')
        || trimmed.chars().any(char::is_whitespace)
    {
        return Err(AppError::validation("Enter a valid email address."));
    }
    Ok(trimmed.to_ascii_lowercase())
}

pub fn validate_display_name(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation("Display name is required."));
    }
    if trimmed.chars().count() > MAX_DISPLAY_NAME_LENGTH {
        return Err(AppError::validation(format!(
            "Display name must be at most {MAX_DISPLAY_NAME_LENGTH} characters."
        )));
    }
    Ok(trimmed.to_string())
}

pub fn validate_new_password(password: &str) -> AppResult<()> {
    let len = password.chars().count();
    if len < MIN_PASSWORD_LENGTH {
        return Err(AppError::validation(format!(
            "Password must be at least {MIN_PASSWORD_LENGTH} characters."
        )));
    }
    if len > MAX_PASSWORD_LENGTH {
        return Err(AppError::validation(format!(
            "Password must be at most {MAX_PASSWORD_LENGTH} characters."
        )));
    }
    Ok(())
}

#[derive(Debug, Default)]
struct AuthInner {
    current_user: Option<UserProfile>,
    failed_attempts: Vec<Instant>,
    locked_until: Option<Instant>,
}

/// Rust-owned in-memory authentication session and failed-login rate limiter.
///
/// The WebView never supplies a trusted `user_id`; every protected command reads the
/// authenticated user from this state. `verification_gate` serializes credential-verification
/// attempts (`login` and `change_password`) across `.await` points so concurrent calls cannot
/// bypass the `MAX_FAILED_ATTEMPTS` limit while Argon2id hashing is in flight.
#[derive(Debug, Default)]
pub struct AuthState {
    inner: Mutex<AuthInner>,
    verification_gate: tokio::sync::Mutex<()>,
}

impl AuthState {
    /// Acquires the async verification gate so `login` / `change_password` throttle checks and
    /// failure recording execute serially without holding the sync `Mutex<AuthInner>` across `.await`.
    pub async fn lock_verification(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.verification_gate.lock().await
    }

    pub fn current_user(&self) -> AppResult<Option<UserProfile>> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| AppError::internal("Auth state mutex poisoned."))?;
        Ok(guard.current_user.clone())
    }

    pub fn require_user(&self) -> AppResult<UserProfile> {
        self.current_user()?.ok_or_else(AppError::unauthorized)
    }

    pub fn set_user(&self, user: UserProfile) -> AppResult<()> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::internal("Auth state mutex poisoned."))?;
        guard.current_user = Some(user);
        guard.failed_attempts.clear();
        guard.locked_until = None;
        Ok(())
    }

    pub fn clear_failures(&self) -> AppResult<()> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::internal("Auth state mutex poisoned."))?;
        guard.failed_attempts.clear();
        guard.locked_until = None;
        Ok(())
    }

    pub fn clear_user(&self) -> AppResult<()> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::internal("Auth state mutex poisoned."))?;
        guard.current_user = None;
        Ok(())
    }

    pub fn check_login_allowed(&self, now: Instant) -> AppResult<()> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::internal("Auth state mutex poisoned."))?;
        if let Some(until) = guard.locked_until {
            if now < until {
                let remaining = until.saturating_duration_since(now).as_secs().max(1);
                return Err(AppError::rate_limited(remaining));
            }
            guard.locked_until = None;
            guard.failed_attempts.clear();
        }
        Ok(())
    }

    pub fn record_login_failure(&self, now: Instant) -> AppResult<()> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::internal("Auth state mutex poisoned."))?;
        guard
            .failed_attempts
            .retain(|ts| now.saturating_duration_since(*ts) < FAILURE_WINDOW);
        guard.failed_attempts.push(now);
        if guard.failed_attempts.len() as u32 >= MAX_FAILED_ATTEMPTS {
            guard.locked_until = Some(now + LOCKOUT_DURATION);
            guard.failed_attempts.clear();
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;

    #[test]
    fn argon2id_hash_uses_owasp_default_phc_format_and_verifies() {
        let hash = hash_password("correct-horse-battery-staple").expect("hash");
        assert!(
            hash.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"),
            "unexpected PHC prefix: {hash}"
        );
        assert!(verify_password("correct-horse-battery-staple", &hash));
        assert!(!verify_password("wrong-password", &hash));

        // Dummy hash must be a valid Argon2id PHC hash and reject arbitrary input.
        let dummy = dummy_password_hash();
        assert!(dummy.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"));
        assert!(!verify_password("any-guess", dummy));
    }

    #[test]
    fn failed_login_throttling_locks_after_threshold_and_recovers() {
        let state = AuthState::default();
        let start = Instant::now();

        for i in 0..MAX_FAILED_ATTEMPTS {
            let now = start + Duration::from_secs(u64::from(i));
            state.check_login_allowed(now).expect("allowed before cap");
            state.record_login_failure(now).expect("record failure");
        }

        let blocked_at = start + Duration::from_secs(u64::from(MAX_FAILED_ATTEMPTS));
        let err = state
            .check_login_allowed(blocked_at)
            .expect_err("must be rate limited");
        assert_eq!(err.code, ErrorCode::RateLimited);

        let after_lockout = blocked_at + LOCKOUT_DURATION;
        state
            .check_login_allowed(after_lockout)
            .expect("cooldown expired");
    }

    #[test]
    fn concurrent_attempts_serialized_by_verification_gate_enforce_limit() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .expect("tokio runtime");
        let state = std::sync::Arc::new(AuthState::default());

        rt.block_on(async {
            let mut handles = Vec::new();
            for _ in 0..(MAX_FAILED_ATTEMPTS + 3) {
                let s = std::sync::Arc::clone(&state);
                handles.push(tokio::spawn(async move {
                    let _gate = s.lock_verification().await;
                    s.check_login_allowed(Instant::now())?;
                    tokio::task::yield_now().await;
                    s.record_login_failure(Instant::now())?;
                    Err::<(), AppError>(AppError::invalid_credentials())
                }));
            }

            let mut invalid_count = 0;
            let mut rate_limited_count = 0;
            for handle in handles {
                match handle.await.expect("task join").unwrap_err().code {
                    ErrorCode::InvalidCredentials => invalid_count += 1,
                    ErrorCode::RateLimited => rate_limited_count += 1,
                    other => panic!("unexpected error code: {other:?}"),
                }
            }

            assert_eq!(invalid_count, MAX_FAILED_ATTEMPTS);
            assert_eq!(rate_limited_count, 3);
        });
    }

    #[test]
    fn validates_email_display_name_and_password() {
        assert_eq!(
            validate_email("  Alice@Example.COM ").unwrap(),
            "alice@example.com"
        );
        assert!(validate_email("not-an-email").is_err());
        assert!(validate_email("a@b").is_err());
        assert!(validate_display_name("   ").is_err());
        assert_eq!(validate_display_name("  田中 太郎 ").unwrap(), "田中 太郎");
        assert!(validate_new_password("short").is_err());
        assert!(validate_new_password("long-enough-pw").is_ok());
    }
}
