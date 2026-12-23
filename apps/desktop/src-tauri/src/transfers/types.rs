use serde::{Deserialize, Serialize};
use std::{io, path::PathBuf, time::SystemTime};

pub type Result<T> = std::result::Result<T, TransferError>;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct TransferError {
    pub code: String,
    pub message: String,
    #[serde(
        rename = "retryAfterSeconds",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub retry_after_seconds: Option<u64>,
}

pub fn error(code: &'static str) -> TransferError {
    let message = match code {
        "changed" => "The file changed while it was being sent.",
        "missing" => "The file is missing. Choose it again.",
        "disk-full" => "There is not enough free space to save this file.",
        "denied" => "Raven does not have access to this file or location.",
        "gone" => "This file is no longer available.",
        "stopped" => "The sender stopped sending this file.",
        "quota" => "There is no room for this file on the server.",
        "not-allowed" => "Raven cannot do that with this file.",
        "network" => "Raven could not complete the request to the server.",
        "invalid" => "Raven could not use these file details.",
        _ => "Raven could not read or save the file.",
    };
    TransferError {
        code: code.into(),
        message: message.into(),
        retry_after_seconds: None,
    }
}

impl From<io::Error> for TransferError {
    fn from(e: io::Error) -> Self {
        error(match e.kind() {
            io::ErrorKind::NotFound => "missing",
            io::ErrorKind::PermissionDenied => "denied",
            io::ErrorKind::StorageFull => "disk-full",
            _ => "io",
        })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub server: String,
    pub user_id: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedFile {
    pub path: PathBuf,
    pub name: String,
    pub size: u64,
    pub modified_ms: u64,
    pub content_type: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    Upload,
    Download,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    Queued,
    Running,
    Waiting,
    Paused,
    Complete,
    Failed,
}

impl Status {
    pub fn scheduled(self) -> bool {
        matches!(self, Self::Queued | Self::Running | Self::Waiting)
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum WaitingFor {
    Network,
    Sender,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transfer {
    pub id: String,
    pub kind: Kind,
    pub conversation_id: String,
    pub attachment_id: String,
    pub name: String,
    pub size: u64,
    pub done_bytes: u64,
    pub bytes_per_second: u64,
    pub state: Status,
    pub waiting_for: Option<WaitingFor>,
    pub slowed: bool,
    pub error: Option<TransferError>,
    pub path: Option<PathBuf>,
}

impl Transfer {
    pub fn new(
        kind: Kind,
        conversation_id: String,
        attachment_id: String,
        name: String,
        size: u64,
    ) -> Self {
        let id = match kind {
            Kind::Upload => attachment_id.clone(),
            Kind::Download => format!("d:{attachment_id}"),
        };
        Self {
            id,
            kind,
            conversation_id,
            attachment_id,
            name,
            size,
            done_bytes: 0,
            bytes_per_second: 0,
            state: Status::Queued,
            waiting_for: None,
            slowed: false,
            error: None,
            path: None,
        }
    }

    pub fn status(&mut self, state: Status) {
        self.state = state;
        self.waiting_for = None;
        self.error = None;
        if state != Status::Complete {
            self.path = None;
        }
        if state != Status::Running {
            self.bytes_per_second = 0;
            self.slowed = false;
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Stamp {
    pub size: u64,
    pub modified: SystemTime,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Record {
    pub view: Transfer,
    pub chunk_size: u64,
    pub local: PathBuf,
    pub stamp: Option<Stamp>,
    pub staged: bool,
    // Which chunks are done. A download checks them against the disk again when it resumes.
    pub hashes: Vec<Option<String>>,
    // Saved before rename so a restart can recognize a completed move.
    pub destination: Option<PathBuf>,
}

impl Record {
    /// A download of a file that is no longer on the server, or never got there.
    pub fn over(&self, code: &str) -> bool {
        self.view.kind == Kind::Download && matches!(code, "gone" | "stopped")
    }

    pub fn bounds(&self, index: usize) -> (u64, u64) {
        let offset = index as u64 * self.chunk_size;
        (offset, self.chunk_size.min(self.view.size - offset))
    }

    pub fn done(&self) -> u64 {
        self.hashes
            .iter()
            .enumerate()
            .filter(|(_, hash)| hash.is_some())
            .map(|(index, _)| self.bounds(index).1)
            .sum()
    }
}

// Bound metadata even when a server or a stale record supplies an invalid layout.
pub fn chunk_count(size: u64, chunk_size: u64) -> Result<usize> {
    if !(256 * 1024..=16 * 1024 * 1024).contains(&chunk_size) || size == 0 {
        return Err(error("invalid"));
    }
    let count = size.div_ceil(chunk_size);
    if count > 1_000_000 {
        return Err(error("invalid"));
    }
    Ok(count as usize)
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(encoded, "{byte:02x}");
    }
    encoded
}
