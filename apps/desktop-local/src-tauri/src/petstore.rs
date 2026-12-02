use std::collections::HashSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use reqwest::header::ACCEPT;
use reqwest::{Client, Response, StatusCode};
use serde_json::{json, Value};
use url::{Host, Url};
use uuid::Uuid;

use crate::dto::{PetItem, PetListResponse, PetStatus};
use crate::error::{AppError, AppResult};

/// Default base URL: the local Swagger Petstore v3 server from `compose.yaml`
/// (`bun run petstore:up`). The sample does not contact a third-party host unless
/// `DESKTOP_LOCAL_PETSTORE_API_URL` points it at one, for example the public sandbox
/// `https://petstore3.swagger.io/api/v3`.
pub const DEFAULT_PETSTORE_API_URL: &str = "http://127.0.0.1:18080/api/v3";
pub const PETSTORE_API_URL_ENV: &str = "DESKTOP_LOCAL_PETSTORE_API_URL";
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
pub const MAX_RESPONSE_BYTES: usize = 1024 * 1024; // 1 MiB
pub const MAX_PETS_RETURNED: usize = 30;
pub const MAX_PET_NAME_CHARS: usize = 120;
pub const MAX_CATEGORY_NAME_CHARS: usize = 80;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Swappable external REST API client trait for the Petstore sample.
///
/// Downstream apps can replace `HttpPetApiClient` with an authenticated intranet client or a
/// test double without modifying Tauri IPC commands or Svelte components.
pub trait PetApiClient: Send + Sync {
    fn base_url(&self) -> &str;
    fn list_pets(&self, status: PetStatus) -> BoxFuture<'_, AppResult<PetListResponse>>;
    fn create_pet(&self, name: &str, status: PetStatus) -> BoxFuture<'_, AppResult<PetItem>>;
    fn update_pet(
        &self,
        id: i64,
        name: &str,
        status: PetStatus,
    ) -> BoxFuture<'_, AppResult<PetItem>>;
    fn delete_pet(&self, id: i64) -> BoxFuture<'_, AppResult<()>>;
}

pub fn validate_pet_name(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation("Pet name cannot be empty."));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(AppError::validation(
            "Pet name must not contain control characters.",
        ));
    }
    if trimmed.chars().count() > MAX_PET_NAME_CHARS {
        return Err(AppError::validation(format!(
            "Pet name must be at most {MAX_PET_NAME_CHARS} characters."
        )));
    }
    Ok(trimmed.to_string())
}

pub fn parse_pet_id(raw: &str) -> AppResult<i64> {
    let trimmed = raw.trim();
    let parsed = trimmed
        .parse::<i64>()
        .map_err(|_| AppError::validation("Pet ID must be a positive integer."))?;
    if parsed <= 0 {
        return Err(AppError::validation("Pet ID must be a positive integer."));
    }
    Ok(parsed)
}

fn is_loopback_host(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

/// Validates and normalizes an external Petstore API base URL.
///
/// Always rejects non-HTTP(S) schemes, embedded credentials, query strings, and fragments.
/// In release builds (`debug_build = false`), allows only `https://` or loopback `http://`
/// (`localhost`, `127.0.0.1`, `[::1]`) to prevent SSRF and cleartext leakage.
pub fn validate_petstore_base_url(raw: &str, debug_build: bool) -> AppResult<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation(
            "External API base URL cannot be empty.",
        ));
    }

    let mut parsed = Url::parse(trimmed)
        .map_err(|err| AppError::validation(format!("Invalid external API base URL: {err}")))?;

    if parsed.host().is_none() {
        return Err(AppError::validation(
            "External API base URL must include a hostname.",
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::validation(
            "External API base URL must not contain embedded credentials.",
        ));
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(AppError::validation(
            "External API base URL must not include a query string or fragment.",
        ));
    }

    match parsed.scheme() {
        "https" => {}
        "http" => {
            if !debug_build && !is_loopback_host(&parsed) {
                return Err(AppError::validation(
                    "External API base URL must use https:// (or loopback http:// for local testing) in release builds.",
                ));
            }
        }
        other => {
            return Err(AppError::validation(format!(
                "Unsupported external API URL scheme '{other}:'; use https://."
            )));
        }
    }

    let normalized_path = parsed.path().trim_end_matches('/').to_string();
    if normalized_path.is_empty() {
        parsed.set_path("/");
    } else {
        parsed.set_path(&normalized_path);
    }

    Ok(parsed)
}

pub fn resolve_petstore_base_url_from(
    override_value: Option<&str>,
    debug_build: bool,
) -> AppResult<Url> {
    let candidate = override_value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_PETSTORE_API_URL);
    validate_petstore_base_url(candidate, debug_build)
}

fn format_display_base_url(url: &Url) -> String {
    url.as_str().trim_end_matches('/').to_string()
}

fn sanitize_text(raw: &str, max_chars: usize) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(max_chars).collect())
}

fn parse_pet_value(value: &Value, fallback_status: Option<PetStatus>) -> Option<PetItem> {
    let obj = value.as_object()?;
    let id = obj.get("id").and_then(Value::as_i64).filter(|id| *id > 0)?;
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .and_then(|raw| sanitize_text(raw, MAX_PET_NAME_CHARS))?;
    let status = obj
        .get("status")
        .and_then(Value::as_str)
        .and_then(PetStatus::parse_loose)
        .or(fallback_status)?;
    let category_name = obj
        .get("category")
        .and_then(Value::as_object)
        .and_then(|category| category.get("name"))
        .and_then(Value::as_str)
        .and_then(|raw| sanitize_text(raw, MAX_CATEGORY_NAME_CHARS));

    Some(PetItem {
        id: id.to_string(),
        name,
        status,
        category_name,
    })
}

fn parse_pet_list(
    bytes: &[u8],
    requested_status: PetStatus,
    max_items: usize,
    api_base_url: String,
) -> AppResult<PetListResponse> {
    let root: Value = serde_json::from_slice(bytes)
        .map_err(|_| AppError::external_api("External API returned invalid JSON."))?;
    let entries = root.as_array().ok_or_else(|| {
        AppError::external_api("External API returned an unexpected payload format.")
    })?;

    let mut seen_ids = HashSet::new();
    let mut items = Vec::new();
    let mut total_received = 0usize;

    for entry in entries {
        let Some(pet) = parse_pet_value(entry, Some(requested_status)) else {
            continue;
        };
        if !seen_ids.insert(pet.id.clone()) {
            continue;
        }
        total_received += 1;
        if items.len() < max_items {
            items.push(pet);
        }
    }

    Ok(PetListResponse {
        items,
        total_received,
        truncated: total_received > max_items,
        api_base_url,
    })
}

fn parse_single_pet_response(
    bytes: &[u8],
    fallback_id: i64,
    fallback_name: &str,
    fallback_status: PetStatus,
) -> AppResult<PetItem> {
    let root: Value = serde_json::from_slice(bytes)
        .map_err(|_| AppError::external_api("External API returned invalid JSON."))?;
    let obj = root.as_object().ok_or_else(|| {
        AppError::external_api("External API returned an unexpected payload format.")
    })?;

    let id = obj
        .get("id")
        .and_then(Value::as_i64)
        .filter(|id| *id > 0)
        .unwrap_or(fallback_id);
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .and_then(|raw| sanitize_text(raw, MAX_PET_NAME_CHARS))
        .unwrap_or_else(|| fallback_name.to_string());
    let status = obj
        .get("status")
        .and_then(Value::as_str)
        .and_then(PetStatus::parse_loose)
        .unwrap_or(fallback_status);
    let category_name = obj
        .get("category")
        .and_then(Value::as_object)
        .and_then(|category| category.get("name"))
        .and_then(Value::as_str)
        .and_then(|raw| sanitize_text(raw, MAX_CATEGORY_NAME_CHARS));

    Ok(PetItem {
        id: id.to_string(),
        name,
        status,
        category_name,
    })
}

/// Builds the `PUT /pet` body from the record currently stored on the API, replacing only
/// `name` and `status`. Every other field of `current` is kept as received.
fn merge_pet_update(
    mut current: serde_json::Map<String, Value>,
    id: i64,
    name: &str,
    status: PetStatus,
) -> Value {
    current.insert("id".to_string(), json!(id));
    current.insert("name".to_string(), json!(name));
    current.insert("status".to_string(), json!(status.as_str()));
    // `photoUrls` is required by the Petstore schema; supply it only when the record lacks it.
    if !current.get("photoUrls").is_some_and(Value::is_array) {
        current.insert("photoUrls".to_string(), json!([]));
    }
    Value::Object(current)
}

fn generate_pet_id() -> i64 {
    let bytes = Uuid::new_v4();
    let raw = u32::from_be_bytes([
        bytes.as_bytes()[0],
        bytes.as_bytes()[1],
        bytes.as_bytes()[2],
        bytes.as_bytes()[3],
    ]);
    100_000 + i64::from(raw % 900_000_000)
}

fn map_reqwest_error(err: reqwest::Error) -> AppError {
    if err.is_timeout() {
        return AppError::external_api(
            "External API request timed out. Check your network connection and try again.",
        );
    }
    if err.is_connect() {
        return AppError::external_api(
            "Could not reach the external API. Check that the API server is running, your network connection, and the API base URL.",
        );
    }
    AppError::external_api(format!("External API request failed: {err}"))
}

fn map_http_status(status: StatusCode, not_found_message: &str) -> AppError {
    match status {
        StatusCode::NOT_FOUND => AppError::not_found(not_found_message),
        StatusCode::BAD_REQUEST
        | StatusCode::METHOD_NOT_ALLOWED
        | StatusCode::UNPROCESSABLE_ENTITY => AppError::validation(format!(
            "External API rejected the request (HTTP {}).",
            status.as_u16()
        )),
        StatusCode::TOO_MANY_REQUESTS => {
            AppError::external_api("External API rate limit reached. Please retry shortly.")
        }
        code if code.is_redirection() => AppError::external_api(
            "External API returned an unexpected redirect (redirects are disabled).",
        ),
        code => AppError::external_api(format!("External API returned HTTP {}.", code.as_u16())),
    }
}

async fn read_bounded_body(mut response: Response, max_bytes: usize) -> AppResult<Vec<u8>> {
    if let Some(content_length) = response.content_length() {
        if content_length > max_bytes as u64 {
            return Err(AppError::external_api(
                "External API response exceeded the maximum allowed size.",
            ));
        }
    }

    let mut buf = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(map_reqwest_error)? {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(AppError::external_api(
                "External API response exceeded the maximum allowed size.",
            ));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

/// Default `reqwest` (rustls + native OS roots) implementation of `PetApiClient`.
pub struct HttpPetApiClient {
    client: Client,
    base_url: Url,
    display_base_url: String,
    max_response_bytes: usize,
    max_pets_returned: usize,
}

impl HttpPetApiClient {
    pub fn new(base_url: Url, timeout: Duration) -> AppResult<Self> {
        Self::with_limits(base_url, timeout, MAX_RESPONSE_BYTES, MAX_PETS_RETURNED)
    }

    pub fn with_limits(
        base_url: Url,
        timeout: Duration,
        max_response_bytes: usize,
        max_pets_returned: usize,
    ) -> AppResult<Self> {
        let mut builder = Client::builder()
            .timeout(timeout)
            .connect_timeout(CONNECT_TIMEOUT.min(timeout))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!(
                env!("CARGO_PKG_NAME"),
                "/",
                env!("CARGO_PKG_VERSION")
            ));
        if is_loopback_host(&base_url) {
            // `reqwest` honors `HTTP_PROXY` / `ALL_PROXY` and does not exempt loopback hosts
            // unless `NO_PROXY` lists them. A loopback API (local stub or dev server) is never
            // reachable through a proxy, so connect to it directly.
            builder = builder.no_proxy();
        }
        let client = builder.build().map_err(|err| {
            AppError::external_api(format!("Failed to initialize HTTP client: {err}"))
        })?;

        let display_base_url = format_display_base_url(&base_url);
        Ok(Self {
            client,
            base_url,
            display_base_url,
            max_response_bytes,
            max_pets_returned,
        })
    }

    fn endpoint(&self, segments: &[&str]) -> AppResult<Url> {
        let mut url = self.base_url.clone();
        {
            let mut path_segments = url
                .path_segments_mut()
                .map_err(|_| AppError::validation("External API base URL cannot be a base URL."))?;
            path_segments.pop_if_empty();
            for segment in segments {
                path_segments.push(segment);
            }
        }
        Ok(url)
    }

    /// Reads one pet as a raw JSON object (`GET /pet/{petId}`), keeping fields this app does
    /// not model so that an update can send them back unchanged.
    async fn fetch_pet_object(&self, id: i64) -> AppResult<serde_json::Map<String, Value>> {
        let id_segment = id.to_string();
        let url = self.endpoint(&["pet", &id_segment])?;

        let response = self
            .client
            .get(url)
            .header(ACCEPT, "application/json")
            .send()
            .await
            .map_err(map_reqwest_error)?;

        if !response.status().is_success() {
            return Err(map_http_status(
                response.status(),
                "Pet not found on the external API.",
            ));
        }

        let bytes = read_bounded_body(response, self.max_response_bytes).await?;
        match serde_json::from_slice(&bytes) {
            Ok(Value::Object(pet)) => Ok(pet),
            Ok(_) => Err(AppError::external_api(
                "External API returned an unexpected payload format.",
            )),
            Err(_) => Err(AppError::external_api(
                "External API returned invalid JSON.",
            )),
        }
    }
}

impl PetApiClient for HttpPetApiClient {
    fn base_url(&self) -> &str {
        &self.display_base_url
    }

    fn list_pets(&self, status: PetStatus) -> BoxFuture<'_, AppResult<PetListResponse>> {
        Box::pin(async move {
            let mut url = self.endpoint(&["pet", "findByStatus"])?;
            url.query_pairs_mut().append_pair("status", status.as_str());

            let response = self
                .client
                .get(url)
                .header(ACCEPT, "application/json")
                .send()
                .await
                .map_err(map_reqwest_error)?;

            if !response.status().is_success() {
                return Err(map_http_status(
                    response.status(),
                    "No pets found for the requested status.",
                ));
            }

            let bytes = read_bounded_body(response, self.max_response_bytes).await?;
            parse_pet_list(
                &bytes,
                status,
                self.max_pets_returned,
                self.display_base_url.clone(),
            )
        })
    }

    fn create_pet(&self, name: &str, status: PetStatus) -> BoxFuture<'_, AppResult<PetItem>> {
        let owned_name = name.to_string();
        Box::pin(async move {
            let clean_name = validate_pet_name(&owned_name)?;
            let generated_id = generate_pet_id();
            let url = self.endpoint(&["pet"])?;
            let payload = json!({
                "id": generated_id,
                "name": clean_name,
                "photoUrls": [],
                "status": status.as_str(),
            });

            let response = self
                .client
                .post(url)
                .header(ACCEPT, "application/json")
                .json(&payload)
                .send()
                .await
                .map_err(map_reqwest_error)?;

            if !response.status().is_success() {
                return Err(map_http_status(
                    response.status(),
                    "Petstore API endpoint was not found.",
                ));
            }

            let bytes = read_bounded_body(response, self.max_response_bytes).await?;
            parse_single_pet_response(&bytes, generated_id, &clean_name, status)
        })
    }

    fn update_pet(
        &self,
        id: i64,
        name: &str,
        status: PetStatus,
    ) -> BoxFuture<'_, AppResult<PetItem>> {
        let owned_name = name.to_string();
        Box::pin(async move {
            if id <= 0 {
                return Err(AppError::validation("Pet ID must be a positive integer."));
            }
            let clean_name = validate_pet_name(&owned_name)?;

            // `PUT /pet` replaces the whole record. Read the current record first and change
            // only the fields this screen edits, so fields it does not show (category,
            // photoUrls, tags, ...) are sent back unchanged instead of being erased.
            let current = self.fetch_pet_object(id).await?;
            let payload = merge_pet_update(current, id, &clean_name, status);
            let url = self.endpoint(&["pet"])?;

            let response = self
                .client
                .put(url)
                .header(ACCEPT, "application/json")
                .json(&payload)
                .send()
                .await
                .map_err(map_reqwest_error)?;

            if !response.status().is_success() {
                return Err(map_http_status(
                    response.status(),
                    "Pet not found on the external API.",
                ));
            }

            let bytes = read_bounded_body(response, self.max_response_bytes).await?;
            parse_single_pet_response(&bytes, id, &clean_name, status)
        })
    }

    fn delete_pet(&self, id: i64) -> BoxFuture<'_, AppResult<()>> {
        Box::pin(async move {
            if id <= 0 {
                return Err(AppError::validation("Pet ID must be a positive integer."));
            }
            let id_segment = id.to_string();
            let url = self.endpoint(&["pet", &id_segment])?;

            let response = self
                .client
                .delete(url)
                .header(ACCEPT, "application/json")
                .send()
                .await
                .map_err(map_reqwest_error)?;

            if !response.status().is_success() {
                return Err(map_http_status(
                    response.status(),
                    "Pet not found on the external API.",
                ));
            }

            // Swagger Petstore v3 responds with plain text ("Pet deleted") on DELETE.
            Ok(())
        })
    }
}

/// Fallback client used when `DESKTOP_LOCAL_PETSTORE_API_URL` is misconfigured at startup.
///
/// Keeps app startup and `/todos` completely unaffected while surfacing an actionable error on `/pets`.
struct UnavailablePetApiClient {
    base_url: String,
    error: AppError,
}

impl PetApiClient for UnavailablePetApiClient {
    fn base_url(&self) -> &str {
        &self.base_url
    }

    fn list_pets(&self, _status: PetStatus) -> BoxFuture<'_, AppResult<PetListResponse>> {
        let err = self.error.clone();
        Box::pin(async move { Err(err) })
    }

    fn create_pet(&self, _name: &str, _status: PetStatus) -> BoxFuture<'_, AppResult<PetItem>> {
        let err = self.error.clone();
        Box::pin(async move { Err(err) })
    }

    fn update_pet(
        &self,
        _id: i64,
        _name: &str,
        _status: PetStatus,
    ) -> BoxFuture<'_, AppResult<PetItem>> {
        let err = self.error.clone();
        Box::pin(async move { Err(err) })
    }

    fn delete_pet(&self, _id: i64) -> BoxFuture<'_, AppResult<()>> {
        let err = self.error.clone();
        Box::pin(async move { Err(err) })
    }
}

/// Builds the default `PetApiClient` from `DESKTOP_LOCAL_PETSTORE_API_URL` (or the local Petstore v3 server).
/// Never fails startup: configuration issues are deferred to `/pets` command invocations.
pub fn build_default_pet_api_client() -> Arc<dyn PetApiClient> {
    let raw_override = std::env::var(PETSTORE_API_URL_ENV).ok();
    match resolve_petstore_base_url_from(raw_override.as_deref(), cfg!(debug_assertions))
        .and_then(|url| HttpPetApiClient::new(url, REQUEST_TIMEOUT))
    {
        Ok(client) => Arc::new(client),
        Err(error) => Arc::new(UnavailablePetApiClient {
            base_url: raw_override.unwrap_or_else(|| DEFAULT_PETSTORE_API_URL.to_string()),
            error,
        }),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::error::ErrorCode;

    struct StubResponse {
        status_line: &'static str,
        content_type: &'static str,
        body: String,
        extra_headers: Vec<(&'static str, &'static str)>,
        delay: Option<Duration>,
    }

    #[derive(Debug, Clone)]
    struct RecordedRequest {
        method: String,
        target: String,
        body: String,
    }

    async fn read_http_request(stream: &mut tokio::net::TcpStream) -> RecordedRequest {
        let mut raw = Vec::new();
        let mut chunk = [0u8; 4096];
        let header_end = loop {
            let n = stream.read(&mut chunk).await.expect("read request headers");
            assert!(n > 0, "unexpected EOF reading HTTP request");
            raw.extend_from_slice(&chunk[..n]);
            if let Some(pos) = raw.windows(4).position(|window| window == b"\r\n\r\n") {
                break pos + 4;
            }
        };

        let header_str = String::from_utf8_lossy(&raw[..header_end]).to_string();
        let mut lines = header_str.lines();
        let request_line = lines.next().expect("HTTP request line");
        let mut parts = request_line.split_whitespace();
        let method = parts.next().expect("HTTP method").to_string();
        let target = parts.next().expect("HTTP target").to_string();

        let content_length = lines
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                if name.eq_ignore_ascii_case("content-length") {
                    value.trim().parse::<usize>().ok()
                } else {
                    None
                }
            })
            .unwrap_or(0);

        while raw.len() < header_end + content_length {
            let n = stream.read(&mut chunk).await.expect("read request body");
            if n == 0 {
                break;
            }
            raw.extend_from_slice(&chunk[..n]);
        }

        let body =
            String::from_utf8_lossy(&raw[header_end..header_end + content_length]).to_string();
        RecordedRequest {
            method,
            target,
            body,
        }
    }

    async fn spawn_stub_server(
        responses: Vec<StubResponse>,
    ) -> (
        Url,
        Arc<Mutex<Vec<RecordedRequest>>>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind local stub server");
        let addr = listener.local_addr().expect("stub local addr");
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let recorded_clone = Arc::clone(&recorded);

        let handle = tokio::spawn(async move {
            for response in responses {
                let (mut stream, _) = listener.accept().await.expect("accept connection");
                let req = read_http_request(&mut stream).await;
                recorded_clone.lock().unwrap().push(req);

                if let Some(delay) = response.delay {
                    tokio::time::sleep(delay).await;
                }

                let mut head = format!(
                    "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n",
                    response.status_line,
                    response.content_type,
                    response.body.len()
                );
                for (name, value) in response.extra_headers {
                    head.push_str(&format!("{name}: {value}\r\n"));
                }
                head.push_str("\r\n");

                let _ = stream.write_all(head.as_bytes()).await;
                let _ = stream.write_all(response.body.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        });

        let url = Url::parse(&format!("http://{addr}/api/v3")).expect("valid stub url");
        (url, recorded, handle)
    }

    #[test]
    fn base_url_validation_enforces_https_or_loopback_in_release() {
        // The default is the local sample server: valid in release builds and never a
        // third-party host.
        let default_url =
            resolve_petstore_base_url_from(None, false).expect("default local server");
        assert!(is_loopback_host(&default_url));
        assert_eq!(
            format_display_base_url(&default_url),
            DEFAULT_PETSTORE_API_URL
        );

        let trimmed =
            validate_petstore_base_url("https://petstore3.swagger.io/api/v3///", false).unwrap();
        assert_eq!(
            format_display_base_url(&trimmed),
            "https://petstore3.swagger.io/api/v3"
        );

        // Loopback HTTP is allowed in both release and debug for local testing.
        assert!(validate_petstore_base_url("http://127.0.0.1:8080/api/v3", false).is_ok());
        assert!(validate_petstore_base_url("http://localhost:8080", false).is_ok());
        assert!(validate_petstore_base_url("http://[::1]:8080/api", false).is_ok());

        // Non-loopback HTTP is rejected in release builds but allowed in debug builds.
        let err = validate_petstore_base_url("http://169.254.169.254/latest", false)
            .expect_err("non-loopback http must fail in release");
        assert_eq!(err.code, ErrorCode::Validation);
        assert!(validate_petstore_base_url("http://intranet.local/api", true).is_ok());

        // Disallowed schemes, credentials, queries, and fragments always fail.
        assert!(validate_petstore_base_url("file:///etc/passwd", true).is_err());
        assert!(validate_petstore_base_url("https://user:pass@example.com/api", true).is_err());
        assert!(validate_petstore_base_url("https://example.com/api?token=1", true).is_err());
        assert!(validate_petstore_base_url("https://example.com/api#frag", true).is_err());
    }

    #[test]
    fn endpoint_joining_avoids_double_slashes() {
        let root_url = Url::parse("http://127.0.0.1:8080/").unwrap();
        let root_client = HttpPetApiClient::new(root_url, REQUEST_TIMEOUT).unwrap();
        assert_eq!(
            root_client
                .endpoint(&["pet", "findByStatus"])
                .unwrap()
                .as_str(),
            "http://127.0.0.1:8080/pet/findByStatus"
        );

        let prefixed_url = Url::parse("https://petstore3.swagger.io/api/v3").unwrap();
        let prefixed_client = HttpPetApiClient::new(prefixed_url, REQUEST_TIMEOUT).unwrap();
        assert_eq!(
            prefixed_client.endpoint(&["pet", "42"]).unwrap().as_str(),
            "https://petstore3.swagger.io/api/v3/pet/42"
        );
    }

    #[test]
    fn defensive_list_parsing_skips_malformed_dedups_and_caps_items() {
        let mut entries = vec![
            json!({"id": -1, "name": "negative id", "status": "available"}),
            json!({"id": 1, "name": "   ", "status": "available"}),
            json!({"id": 2, "status": "available"}),
            json!({"id": 10, "name": "Mochi\n\t", "category": {"id": 1, "name": "Dogs"}, "status": "available"}),
            json!({"id": 10, "name": "Duplicate Mochi", "status": "available"}),
        ];
        for i in 11..=45 {
            entries.push(json!({"id": i, "name": format!("Pet {i}"), "status": "unknown-status"}));
        }
        let raw = serde_json::to_vec(&entries).unwrap();
        let parsed = parse_pet_list(
            &raw,
            PetStatus::Available,
            MAX_PETS_RETURNED,
            DEFAULT_PETSTORE_API_URL.to_string(),
        )
        .expect("list should parse defensively");

        assert_eq!(parsed.items.len(), MAX_PETS_RETURNED);
        assert_eq!(parsed.total_received, 36);
        assert!(parsed.truncated);
        assert_eq!(parsed.items[0].id, "10");
        assert_eq!(parsed.items[0].name, "Mochi");
        assert_eq!(parsed.items[0].category_name.as_deref(), Some("Dogs"));
        assert_eq!(parsed.items[1].status, PetStatus::Available);
    }

    #[tokio::test]
    async fn http_client_crud_round_trip_against_local_stub() {
        let (base_url, recorded, server) = spawn_stub_server(vec![
            StubResponse {
                status_line: "200 OK",
                content_type: "application/json",
                body: json!([
                    {"id": 10, "name": "Mochi", "category": {"id": 1, "name": "Dogs"}, "status": "available"}
                ])
                .to_string(),
                extra_headers: vec![],
                delay: None,
            },
            StubResponse {
                status_line: "200 OK",
                content_type: "application/json",
                body: json!({"id": 777001, "name": "Sora", "status": "pending"}).to_string(),
                extra_headers: vec![],
                delay: None,
            },
            // `update_pet` reads the stored record first (`GET /pet/{petId}`) ...
            StubResponse {
                status_line: "200 OK",
                content_type: "application/json",
                body: json!({
                    "id": 777001,
                    "name": "Sora",
                    "category": {"id": 3, "name": "Birds"},
                    "photoUrls": ["sora.png"],
                    "tags": [{"id": 1, "name": "tag1"}],
                    "status": "pending"
                })
                .to_string(),
                extra_headers: vec![],
                delay: None,
            },
            // ... and then replaces it (`PUT /pet`).
            StubResponse {
                status_line: "200 OK",
                content_type: "application/json",
                body: json!({
                    "id": 777001,
                    "name": "Sora Updated",
                    "category": {"id": 3, "name": "Birds"},
                    "photoUrls": ["sora.png"],
                    "tags": [{"id": 1, "name": "tag1"}],
                    "status": "sold"
                })
                .to_string(),
                extra_headers: vec![],
                delay: None,
            },
            StubResponse {
                status_line: "200 OK",
                content_type: "text/plain",
                body: "Pet deleted".to_string(),
                extra_headers: vec![],
                delay: None,
            },
        ])
        .await;

        let client = HttpPetApiClient::new(base_url.clone(), REQUEST_TIMEOUT).unwrap();

        let listed = client.list_pets(PetStatus::Available).await.unwrap();
        assert_eq!(listed.items.len(), 1);
        assert_eq!(listed.items[0].id, "10");
        assert_eq!(listed.items[0].name, "Mochi");
        assert_eq!(listed.items[0].category_name.as_deref(), Some("Dogs"));
        assert!(!listed.truncated);
        assert_eq!(listed.api_base_url, format_display_base_url(&base_url));

        let created = client.create_pet("Sora", PetStatus::Pending).await.unwrap();
        assert_eq!(created.id, "777001");
        assert_eq!(created.name, "Sora");
        assert_eq!(created.status, PetStatus::Pending);

        let updated = client
            .update_pet(777001, "Sora Updated", PetStatus::Sold)
            .await
            .unwrap();
        assert_eq!(updated.id, "777001");
        assert_eq!(updated.name, "Sora Updated");
        assert_eq!(updated.status, PetStatus::Sold);
        assert_eq!(updated.category_name.as_deref(), Some("Birds"));

        client.delete_pet(777001).await.unwrap();

        server.await.unwrap();
        let requests = recorded.lock().unwrap();
        assert_eq!(requests.len(), 5);
        assert_eq!(requests[0].method, "GET");
        assert_eq!(
            requests[0].target,
            "/api/v3/pet/findByStatus?status=available"
        );
        assert_eq!(requests[1].method, "POST");
        assert_eq!(requests[1].target, "/api/v3/pet");
        let post_body: Value = serde_json::from_str(&requests[1].body).unwrap();
        assert_eq!(post_body["name"], "Sora");
        assert_eq!(post_body["status"], "pending");
        assert!(post_body["id"].as_i64().unwrap() >= 100_000);
        assert_eq!(requests[2].method, "GET");
        assert_eq!(requests[2].target, "/api/v3/pet/777001");
        assert_eq!(requests[3].method, "PUT");
        assert_eq!(requests[3].target, "/api/v3/pet");
        let put_body: Value = serde_json::from_str(&requests[3].body).unwrap();
        // Only `name` and `status` change; the fields this app does not edit are sent back as read.
        assert_eq!(
            put_body,
            json!({
                "id": 777001,
                "name": "Sora Updated",
                "category": {"id": 3, "name": "Birds"},
                "photoUrls": ["sora.png"],
                "tags": [{"id": 1, "name": "tag1"}],
                "status": "sold"
            })
        );
        assert_eq!(requests[4].method, "DELETE");
        assert_eq!(requests[4].target, "/api/v3/pet/777001");
    }

    #[test]
    fn update_payload_keeps_unedited_fields_and_supplies_required_photo_urls() {
        let stored = json!({
            "id": 4,
            "name": "Dog 1",
            "category": {"id": 1, "name": "Dogs"},
            "photoUrls": ["url1", "url2"],
            "tags": [{"id": 1, "name": "tag1"}],
            "status": "available",
            "vendorExtension": {"kept": true}
        });
        let Value::Object(stored) = stored else {
            unreachable!("literal is an object")
        };
        assert_eq!(
            merge_pet_update(stored, 4, "Dog 1 renamed", PetStatus::Sold),
            json!({
                "id": 4,
                "name": "Dog 1 renamed",
                "category": {"id": 1, "name": "Dogs"},
                "photoUrls": ["url1", "url2"],
                "tags": [{"id": 1, "name": "tag1"}],
                "status": "sold",
                "vendorExtension": {"kept": true}
            })
        );

        // A stored record without `photoUrls` (or with a non-array value) still yields a valid body.
        for photo_urls in [None, Some(Value::Null)] {
            let mut minimal = serde_json::Map::new();
            minimal.insert("id".to_string(), json!(9));
            if let Some(value) = photo_urls {
                minimal.insert("photoUrls".to_string(), value);
            }
            assert_eq!(
                merge_pet_update(minimal, 9, "Rufus", PetStatus::Pending),
                json!({"id": 9, "name": "Rufus", "photoUrls": [], "status": "pending"})
            );
        }
    }

    #[tokio::test]
    async fn update_does_not_send_put_when_the_pet_cannot_be_read() {
        let (base_url, recorded, server) = spawn_stub_server(vec![StubResponse {
            status_line: "404 Not Found",
            content_type: "application/json",
            body: "Pet not found".to_string(),
            extra_headers: vec![],
            delay: None,
        }])
        .await;

        let client = HttpPetApiClient::new(base_url, REQUEST_TIMEOUT).unwrap();
        let err = client
            .update_pet(424242, "Nobody", PetStatus::Sold)
            .await
            .expect_err("a missing pet must not be created by an update");
        assert_eq!(err.code, ErrorCode::NotFound);

        server.await.unwrap();
        let requests = recorded.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].method, "GET");
        assert_eq!(requests[0].target, "/api/v3/pet/424242");
    }

    #[tokio::test]
    async fn http_client_maps_errors_redirects_timeouts_and_oversized_bodies() {
        let (base_url, _recorded, server) = spawn_stub_server(vec![
            StubResponse {
                status_line: "404 Not Found",
                content_type: "application/json",
                body: json!({"message": "Pet not found"}).to_string(),
                extra_headers: vec![],
                delay: None,
            },
            StubResponse {
                status_line: "503 Service Unavailable",
                content_type: "text/plain",
                body: "upstream error".to_string(),
                extra_headers: vec![],
                delay: None,
            },
            StubResponse {
                status_line: "302 Found",
                content_type: "text/plain",
                body: String::new(),
                extra_headers: vec![("Location", "http://169.254.169.254/latest")],
                delay: None,
            },
            StubResponse {
                status_line: "200 OK",
                content_type: "application/json",
                body: format!("[{}]", "{\"id\":1,\"name\":\"big\"}".repeat(32)),
                extra_headers: vec![],
                delay: None,
            },
            StubResponse {
                status_line: "200 OK",
                content_type: "application/json",
                body: "[]".to_string(),
                extra_headers: vec![],
                delay: Some(Duration::from_millis(250)),
            },
        ])
        .await;

        let client =
            HttpPetApiClient::with_limits(base_url, Duration::from_millis(100), 128, 30).unwrap();

        let err_404 = client.delete_pet(999).await.expect_err("404 must fail");
        assert_eq!(err_404.code, ErrorCode::NotFound);

        let err_503 = client
            .list_pets(PetStatus::Available)
            .await
            .expect_err("503 must fail");
        assert_eq!(err_503.code, ErrorCode::ExternalApi);
        assert!(err_503.message.contains("503"));

        let err_redirect = client
            .list_pets(PetStatus::Available)
            .await
            .expect_err("redirect must be rejected");
        assert_eq!(err_redirect.code, ErrorCode::ExternalApi);
        assert!(err_redirect.message.contains("redirect"));

        let err_large = client
            .list_pets(PetStatus::Available)
            .await
            .expect_err("oversized body must be rejected");
        assert_eq!(err_large.code, ErrorCode::ExternalApi);
        assert!(err_large.message.contains("maximum allowed size"));

        let err_timeout = client
            .list_pets(PetStatus::Available)
            .await
            .expect_err("slow response must time out");
        assert_eq!(err_timeout.code, ErrorCode::ExternalApi);
        assert!(err_timeout.message.contains("timed out"));

        server.await.unwrap();
    }

    #[tokio::test]
    async fn unavailable_client_returns_config_error_without_panicking() {
        let client = UnavailablePetApiClient {
            base_url: "ftp://invalid.example".to_string(),
            error: AppError::validation("Unsupported scheme"),
        };
        assert_eq!(client.base_url(), "ftp://invalid.example");
        let err = client
            .list_pets(PetStatus::Available)
            .await
            .expect_err("must return configured error");
        assert_eq!(err.code, ErrorCode::Validation);
    }
}
