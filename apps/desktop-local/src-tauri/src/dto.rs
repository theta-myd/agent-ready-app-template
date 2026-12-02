use serde::{Deserialize, Serialize};

use crate::repo::{TodoRecord, UserRecord};

/// Public user profile returned across IPC (never includes `password_hash`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    pub id: String,
    pub email: String,
    pub display_name: String,
    pub role: String,
}

impl From<&UserRecord> for UserProfile {
    fn from(record: &UserRecord) -> Self {
        Self {
            id: record.id.clone(),
            email: record.email.clone(),
            display_name: record.display_name.clone(),
            role: record.role.clone(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthBootstrapState {
    SetupRequired,
    Unauthenticated,
    Authenticated,
}

/// Optional debug-only sign-in hint surfaced on `/login` in debug builds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevHint {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatusResponse {
    pub state: AuthBootstrapState,
    pub user: Option<UserProfile>,
    pub dev_hint: Option<DevHint>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoItem {
    pub id: String,
    pub user_id: String,
    pub title: String,
    pub completed: bool,
    pub created_at: String,
    pub updated_at: String,
}

impl From<TodoRecord> for TodoItem {
    fn from(record: TodoRecord) -> Self {
        Self {
            id: record.id,
            user_id: record.user_id,
            title: record.title,
            completed: record.completed,
            created_at: record.created_at,
            updated_at: record.updated_at,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub exported_count: usize,
    pub file_name: Option<String>,
    pub cancelled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub imported_count: usize,
    pub cancelled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub build_mode: String,
    pub database_status: String,
    pub single_instance_enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportTodoItem {
    pub title: String,
    pub completed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportEnvelope {
    pub schema_version: u32,
    pub exported_at: String,
    pub todos: Vec<ExportTodoItem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PetStatus {
    Available,
    Pending,
    Sold,
}

impl PetStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Available => "available",
            Self::Pending => "pending",
            Self::Sold => "sold",
        }
    }

    pub fn parse_loose(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "available" => Some(Self::Available),
            "pending" => Some(Self::Pending),
            "sold" => Some(Self::Sold),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetItem {
    pub id: String,
    pub name: String,
    pub status: PetStatus,
    pub category_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetListResponse {
    pub items: Vec<PetItem>,
    pub total_received: usize,
    pub truncated: bool,
    pub api_base_url: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::AppError;
    use serde_json::Value;

    #[test]
    fn shared_ipc_contract_fixtures_round_trip() {
        let raw = include_str!("../../tests/contracts/ipc-fixtures.json");
        let root: Value = serde_json::from_str(raw).expect("ipc-fixtures.json must be valid JSON");

        fn assert_round_trip<T>(value: &Value, name: &str)
        where
            T: serde::de::DeserializeOwned + Serialize,
        {
            let parsed: T = serde_json::from_value(value.clone())
                .unwrap_or_else(|err| panic!("failed to deserialize {name}: {err}"));
            let serialized = serde_json::to_value(&parsed)
                .unwrap_or_else(|err| panic!("failed to serialize {name}: {err}"));
            assert_eq!(
                &serialized, value,
                "JSON contract mismatch for fixture `{name}`"
            );
        }

        assert_round_trip::<AuthStatusResponse>(
            &root["authStatusSetupRequired"],
            "authStatusSetupRequired",
        );
        assert_round_trip::<AuthStatusResponse>(
            &root["authStatusUnauthenticated"],
            "authStatusUnauthenticated",
        );
        assert_round_trip::<AuthStatusResponse>(
            &root["authStatusAuthenticated"],
            "authStatusAuthenticated",
        );
        assert_round_trip::<TodoItem>(&root["todoItem"], "todoItem");
        assert_round_trip::<ExportResult>(&root["exportResult"], "exportResult");
        assert_round_trip::<ImportResult>(&root["importResult"], "importResult");
        assert_round_trip::<AppInfo>(&root["appInfo"], "appInfo");
        assert_round_trip::<ExportEnvelope>(&root["exportEnvelope"], "exportEnvelope");
        assert_round_trip::<PetItem>(&root["petItem"], "petItem");
        assert_round_trip::<PetListResponse>(&root["petListResponse"], "petListResponse");
        assert_round_trip::<AppError>(&root["appError"], "appError");
        assert_round_trip::<AppError>(&root["externalApiError"], "externalApiError");
    }
}
