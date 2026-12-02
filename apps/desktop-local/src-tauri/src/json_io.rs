use std::io::Read;

use crate::dto::{ExportEnvelope, ExportTodoItem};
use crate::error::{AppError, AppResult};
use crate::repo::{ImportTodoInput, TodoRecord};

pub const EXPORT_SCHEMA_VERSION: u32 = 1;
pub const MAX_IMPORT_BYTES: u64 = 1_048_576; // 1 MiB
pub const MAX_IMPORT_ITEMS: usize = 1_000;
pub const MAX_TODO_TITLE_LENGTH: usize = 200;

pub fn validate_todo_title(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation("Todo title cannot be empty."));
    }
    if trimmed.chars().count() > MAX_TODO_TITLE_LENGTH {
        return Err(AppError::validation(format!(
            "Todo title must be at most {MAX_TODO_TITLE_LENGTH} characters."
        )));
    }
    Ok(trimmed.to_string())
}

/// Serializes the authenticated user's todos into a versioned JSON export envelope.
pub fn serialize_export(todos: &[TodoRecord], exported_at: String) -> AppResult<Vec<u8>> {
    let envelope = ExportEnvelope {
        schema_version: EXPORT_SCHEMA_VERSION,
        exported_at,
        todos: todos
            .iter()
            .map(|todo| ExportTodoItem {
                title: todo.title.clone(),
                completed: todo.completed,
            })
            .collect(),
    };
    serde_json::to_vec_pretty(&envelope)
        .map_err(|err| AppError::internal(format!("Failed to serialize export JSON: {err}")))
}

/// Reads at most `MAX_IMPORT_BYTES` bytes from `reader`, failing closed if the stream
/// produces more than `MAX_IMPORT_BYTES` bytes (does not rely solely on file metadata).
pub fn read_bounded_import_bytes<R: Read>(reader: R) -> AppResult<Vec<u8>> {
    let mut buf = Vec::new();
    reader
        .take(MAX_IMPORT_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|err| AppError::io(format!("Failed to read import file: {err}")))?;
    if buf.len() as u64 > MAX_IMPORT_BYTES {
        return Err(AppError::validation(format!(
            "Import file exceeds the maximum allowed size of {} bytes (1 MiB).",
            MAX_IMPORT_BYTES
        )));
    }
    Ok(buf)
}

/// Parses and validates a versioned JSON import envelope into sanitized `ImportTodoInput` items.
pub fn parse_and_validate_import(bytes: &[u8]) -> AppResult<Vec<ImportTodoInput>> {
    if bytes.len() as u64 > MAX_IMPORT_BYTES {
        return Err(AppError::validation(format!(
            "Import file exceeds the maximum allowed size of {} bytes (1 MiB).",
            MAX_IMPORT_BYTES
        )));
    }

    let envelope: ExportEnvelope = serde_json::from_slice(bytes)
        .map_err(|err| AppError::validation(format!("Invalid JSON export file: {err}")))?;

    if envelope.schema_version != EXPORT_SCHEMA_VERSION {
        return Err(AppError::validation(format!(
            "Unsupported export schemaVersion {}; expected {EXPORT_SCHEMA_VERSION}.",
            envelope.schema_version
        )));
    }

    if envelope.todos.len() > MAX_IMPORT_ITEMS {
        return Err(AppError::validation(format!(
            "Import file contains {} todos; maximum allowed per import is {MAX_IMPORT_ITEMS}.",
            envelope.todos.len()
        )));
    }

    let mut validated = Vec::with_capacity(envelope.todos.len());
    for (idx, item) in envelope.todos.iter().enumerate() {
        let title = validate_todo_title(&item.title).map_err(|err| {
            AppError::validation(format!("Invalid todo at index {idx}: {}", err.message))
        })?;
        validated.push(ImportTodoInput {
            title,
            completed: item.completed,
        });
    }

    Ok(validated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;

    #[test]
    fn round_trips_export_and_import_envelope() {
        let todos = vec![
            TodoRecord {
                id: "1".to_string(),
                user_id: "u1".to_string(),
                title: "Write tests".to_string(),
                completed: false,
                created_at: "2026-12-02T00:00:00Z".to_string(),
                updated_at: "2026-12-02T00:00:00Z".to_string(),
            },
            TodoRecord {
                id: "2".to_string(),
                user_id: "u1".to_string(),
                title: "Ship single binary".to_string(),
                completed: true,
                created_at: "2026-12-02T00:00:00Z".to_string(),
                updated_at: "2026-12-02T00:00:00Z".to_string(),
            },
        ];

        let bytes = serialize_export(&todos, "2026-12-02T00:00:00Z".to_string()).expect("export");
        let bounded = read_bounded_import_bytes(&bytes[..]).expect("bounded read");
        let parsed = parse_and_validate_import(&bounded).expect("import");
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].title, "Write tests");
        assert!(!parsed[0].completed);
        assert_eq!(parsed[1].title, "Ship single binary");
        assert!(parsed[1].completed);
    }

    #[test]
    fn bounded_read_rejects_streams_over_1_mib() {
        let oversized = vec![b'a'; (MAX_IMPORT_BYTES as usize) + 1];
        let err = read_bounded_import_bytes(&oversized[..]).expect_err("must reject > 1 MiB");
        assert_eq!(err.code, ErrorCode::Validation);
        assert!(err.message.contains("1 MiB"));
    }

    #[test]
    fn rejects_unsupported_schema_too_many_items_and_bad_titles() {
        let bad_schema = br#"{"schemaVersion":2,"exportedAt":"2026-12-02T00:00:00Z","todos":[]}"#;
        assert_eq!(
            parse_and_validate_import(bad_schema).unwrap_err().code,
            ErrorCode::Validation
        );

        let blank_title = br#"{"schemaVersion":1,"exportedAt":"2026-12-02T00:00:00Z","todos":[{"title":"   ","completed":false}]}"#;
        assert_eq!(
            parse_and_validate_import(blank_title).unwrap_err().code,
            ErrorCode::Validation
        );

        let too_long = "x".repeat(MAX_TODO_TITLE_LENGTH + 1);
        let long_json = format!(
            r#"{{"schemaVersion":1,"exportedAt":"2026-12-02T00:00:00Z","todos":[{{"title":"{too_long}","completed":false}}]}}"#
        );
        assert_eq!(
            parse_and_validate_import(long_json.as_bytes())
                .unwrap_err()
                .code,
            ErrorCode::Validation
        );

        let many: Vec<ExportTodoItem> = (0..=MAX_IMPORT_ITEMS)
            .map(|i| ExportTodoItem {
                title: format!("Todo {i}"),
                completed: false,
            })
            .collect();
        let envelope = ExportEnvelope {
            schema_version: EXPORT_SCHEMA_VERSION,
            exported_at: "2026-12-02T00:00:00Z".to_string(),
            todos: many,
        };
        let bytes = serde_json::to_vec(&envelope).unwrap();
        assert_eq!(
            parse_and_validate_import(&bytes).unwrap_err().code,
            ErrorCode::Validation
        );
    }
}
