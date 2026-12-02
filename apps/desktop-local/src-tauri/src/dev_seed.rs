//! Development-only test user seeding.
//!
//! This entire module is conditionally compiled under `#[cfg(debug_assertions)]` in `lib.rs`
//! so neither its code nor its default credential constants ever enter release binaries.

use crate::auth;
use crate::dto::DevHint;
use crate::error::AppResult;
use crate::repo::{AppStore, NewUser};

pub const DEV_SEED_EMAIL_ENV: &str = "DESKTOP_LOCAL_DEV_EMAIL";
pub const DEV_SEED_PASSWORD_ENV: &str = "DESKTOP_LOCAL_DEV_PASSWORD";

pub const DEFAULT_DEV_EMAIL: &str = "demo@example.com";
pub const DEFAULT_DEV_PASSWORD: &str = "demo-local-password";
pub const DEFAULT_DEV_DISPLAY_NAME: &str = "Demo User";

pub fn configured_dev_credentials() -> DevHint {
    let email = std::env::var(DEV_SEED_EMAIL_ENV)
        .ok()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_DEV_EMAIL.to_string());
    let password = std::env::var(DEV_SEED_PASSWORD_ENV)
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_DEV_PASSWORD.to_string());
    DevHint { email, password }
}

/// Seeds a local development account when the `users` table is empty.
/// Returns the hint credentials when the dev account exists so `/login` can display a debug banner.
pub fn seed_dev_user_if_empty(store: &dyn AppStore) -> AppResult<Option<DevHint>> {
    let hint = configured_dev_credentials();
    if store.count_users()? == 0 {
        let password_hash = auth::hash_password(&hint.password)?;
        store.create_initial_user(NewUser {
            email: hint.email.clone(),
            display_name: DEFAULT_DEV_DISPLAY_NAME.to_string(),
            password_hash,
            role: "user".to_string(),
        })?;
        return Ok(Some(hint));
    }

    // Surface the dev hint on `/login` only if the configured dev email exists in the store.
    if store.find_by_email(&hint.email)?.is_some() {
        Ok(Some(hint))
    } else {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::SqliteStore;
    use crate::repo::UserRepository;

    #[test]
    fn seeds_dev_user_once_when_empty() {
        let store = SqliteStore::open_in_memory().expect("store");
        let hint = seed_dev_user_if_empty(&store)
            .expect("seed")
            .expect("hint returned");
        assert_eq!(store.count_users().unwrap(), 1);
        let user = store.find_by_email(&hint.email).unwrap().expect("user");
        assert!(auth::verify_password(&hint.password, &user.password_hash));

        // Second call is idempotent and does not duplicate users.
        let _ = seed_dev_user_if_empty(&store).expect("second seed");
        assert_eq!(store.count_users().unwrap(), 1);
    }
}
