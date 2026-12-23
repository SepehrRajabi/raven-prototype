use super::types::*;
use reqwest::{header, Client, Method, RequestBuilder, Response, StatusCode, Url};
use serde::de::DeserializeOwned;
use std::time::{Duration, SystemTime};
use tokio_util::sync::CancellationToken;

pub const BLOCK: usize = 64 * 1024;
const MAX_JSON: usize = 12 * 1024 * 1024;

#[derive(Debug)]
pub enum Failure {
    Retry(WaitingFor, Duration),
    Fatal(TransferError),
    Cancelled,
}

impl From<TransferError> for Failure {
    fn from(error: TransferError) -> Self {
        Self::Fatal(error)
    }
}
impl From<std::io::Error> for Failure {
    fn from(error: std::io::Error) -> Self {
        Self::Fatal(error.into())
    }
}
impl From<reqwest::Error> for Failure {
    fn from(error: reqwest::Error) -> Self {
        if error.is_builder() || error.is_redirect() {
            Self::Fatal(super::types::error("network"))
        } else {
            retry_network()
        }
    }
}

pub type Attempt<T> = std::result::Result<T, Failure>;

pub fn retry_network() -> Failure {
    Failure::Retry(WaitingFor::Network, Duration::ZERO)
}

pub fn canonical_account(mut account: Account) -> Result<Account> {
    let server = Url::parse(account.server.trim()).map_err(|_| error("invalid"))?;
    let loopback = server.host_str().is_some_and(|host| {
        host == "localhost"
            || host
                .trim_matches(['[', ']'])
                .parse::<std::net::IpAddr>()
                .is_ok_and(|ip| ip.is_loopback())
    });
    if (server.scheme() != "https" && !(server.scheme() == "http" && loopback))
        || server.host_str().is_none()
        || server.password().is_some()
        || !server.username().is_empty()
        || server.query().is_some()
        || server.fragment().is_some()
        || !valid_id(&account.user_id)
    {
        return Err(error("invalid"));
    }
    account.server = server.as_str().trim_end_matches('/').to_owned();
    Ok(account)
}

pub fn client() -> Result<Client> {
    Client::builder()
        .use_rustls_tls()
        .http1_only()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .tcp_keepalive(Duration::from_secs(2))
        .tcp_keepalive_interval(Duration::from_secs(1))
        .tcp_keepalive_retries(3)
        .pool_max_idle_per_host(super::priority::MAX_LANES)
        .build()
        .map_err(|_| error("network"))
}

#[derive(Clone)]
pub struct Api {
    client: Client,
    session: header::HeaderValue,
    pub account: Account,
    version: String,
}

impl Api {
    pub fn new(account: Account, token: String, version: String) -> Result<Self> {
        let mut session = header::HeaderValue::from_str(&token).map_err(|_| error("invalid"))?;
        if session.is_empty() {
            return Err(error("denied"));
        }
        session.set_sensitive(true);
        Ok(Self {
            client: client()?,
            session,
            account,
            version,
        })
    }

    pub fn same_session(&self, other: &Self) -> bool {
        self.account == other.account && self.session == other.session
    }

    pub fn safe_error_message(&self, message: &str) -> bool {
        !self
            .session
            .to_str()
            .is_ok_and(|token| message.contains(token))
    }

    pub fn request(&self, method: Method, path: &str) -> RequestBuilder {
        let os = match std::env::consts::OS {
            "windows" => "Windows",
            "macos" => "macOS",
            "linux" => "Linux",
            _ => "Unknown",
        };
        self.client
            .request(method, format!("{}{path}", self.account.server))
            .header("X-Session-ID", self.session.clone())
            .header("X-Raven-Client-Version", &self.version)
            .header("X-Raven-Capabilities", "chat-v1")
            .header("X-Raven-OS", os)
            .header("X-Raven-Device", "Raven Desktop")
            .header(header::ACCEPT, "application/json")
    }

    pub fn file_path(record: &Record) -> String {
        format!(
            "/v1/chat/conversations/{}/attachments/{}/file",
            record.view.conversation_id, record.view.attachment_id
        )
    }

    pub async fn verify(&self, stop: &CancellationToken) -> Attempt<()> {
        #[derive(serde::Deserialize)]
        struct User {
            id: String,
        }
        #[derive(serde::Deserialize)]
        struct Me {
            user: User,
        }
        let request = self
            .request(Method::GET, "/v1/auth/me")
            .timeout(Duration::from_secs(10));
        let me: Me = json(send(request, stop, false).await?, stop).await?;
        if me.user.id != self.account.user_id {
            return Err(error("denied").into());
        }
        Ok(())
    }
}

pub fn retry_after(headers: &header::HeaderMap) -> Duration {
    retry_after_time(headers).unwrap_or_default()
}

pub fn retry_after_time(headers: &header::HeaderMap) -> Option<Duration> {
    headers
        .get(header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            value
                .parse::<u64>()
                .ok()
                .map(Duration::from_secs)
                .or_else(|| {
                    httpdate::parse_http_date(value)
                        .ok()
                        .map(|date| date.duration_since(SystemTime::now()).unwrap_or_default())
                })
        })
}

pub async fn send(
    request: RequestBuilder,
    stop: &CancellationToken,
    upload: bool,
) -> Attempt<Response> {
    let response = tokio::select! {
        _ = stop.cancelled() => return Err(Failure::Cancelled),
        response = request.send() => response?,
    };
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    if status == StatusCode::TOO_MANY_REQUESTS || status.is_server_error() {
        return Err(Failure::Retry(
            WaitingFor::Network,
            retry_after(response.headers()),
        ));
    }
    Err(error(match status {
        StatusCode::NOT_FOUND => "gone",
        StatusCode::GONE => "stopped",
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => "denied",
        StatusCode::PAYLOAD_TOO_LARGE => "quota",
        StatusCode::CONFLICT if upload => {
            // PUT distinguishes conflicting bytes from a stopped upload in its error body.
            let bytes = read_limited(response, stop, 4096).await?;
            if String::from_utf8_lossy(&bytes).contains("no longer being sent") {
                "stopped"
            } else {
                "changed"
            }
        }
        StatusCode::CONFLICT => "stopped",
        status if status.is_redirection() => "network",
        _ => "invalid",
    })
    .into())
}

pub async fn response_block(
    response: &mut Response,
    stop: &CancellationToken,
    timeout: Duration,
) -> Attempt<Option<impl AsRef<[u8]>>> {
    tokio::select! {
        _ = stop.cancelled() => Err(Failure::Cancelled),
        result = tokio::time::timeout(timeout, response.chunk()) => {
            result.map_err(|_| retry_network())?.map_err(Into::into)
        }
    }
}

pub(crate) async fn read_limited(
    mut response: Response,
    stop: &CancellationToken,
    limit: usize,
) -> Attempt<Vec<u8>> {
    let mut body = Vec::new();
    while let Some(block) = response_block(&mut response, stop, Duration::from_secs(20)).await? {
        if body.len() + block.as_ref().len() > limit {
            return Err(error("invalid").into());
        }
        body.extend_from_slice(block.as_ref());
    }
    Ok(body)
}

pub async fn json<T: DeserializeOwned>(response: Response, stop: &CancellationToken) -> Attempt<T> {
    let body = read_limited(response, stop, MAX_JSON).await?;
    serde_json::from_slice(&body).map_err(|_| error("invalid").into())
}

pub fn backoff(attempt: u32, requested: Duration) -> Duration {
    // Recheck promptly after an outage. Retry-After takes priority over the cap.
    let millis = (250_u64 << attempt.min(3)).min(1_750);
    let jitter = u64::from(uuid::Uuid::new_v4().as_bytes()[0]);
    requested.max(Duration::from_millis(millis + jitter))
}
