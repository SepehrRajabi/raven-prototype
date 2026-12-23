use super::{
    disk,
    manager::Transfers,
    net::{self, Api},
    priority::Priority,
    types::*,
    worker,
};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
    time::{sleep, timeout, Instant},
};
use tokio_util::sync::CancellationToken;

const CHUNK: u64 = 256 * 1024;

struct Request {
    method: String,
    path: String,
    headers: BTreeMap<String, String>,
    body: Vec<u8>,
}

struct Answer {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
    delay: Duration,
}

impl Answer {
    fn new(status: u16, body: impl Into<Vec<u8>>) -> Self {
        Self {
            status,
            headers: Vec::new(),
            body: body.into(),
            delay: Duration::ZERO,
        }
    }

    fn header(mut self, name: &str, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }
}

struct Server {
    url: String,
    task: JoinHandle<()>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Server {
    async fn new(handler: impl Fn(Request) -> Option<Answer> + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let handler = Arc::new(handler);
        let task = tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                let handler = Arc::clone(&handler);
                tokio::spawn(async move {
                    let _ = respond(socket, |request| handler(request)).await;
                });
            }
        });
        Self { url, task }
    }

    fn account(&self, user_id: &str) -> Account {
        Account {
            server: self.url.clone(),
            user_id: user_id.into(),
        }
    }

    fn api(&self, user_id: &str, token: &str) -> Api {
        Api::new(self.account(user_id), token.into(), "0.1.11".into()).unwrap()
    }
}

async fn respond(
    mut socket: TcpStream,
    handler: impl FnOnce(Request) -> Option<Answer>,
) -> std::io::Result<()> {
    let mut input = BufReader::new(&mut socket);
    let mut first = String::new();
    input.read_line(&mut first).await?;
    let mut start = first.split_ascii_whitespace();
    let (Some(method), Some(path), Some("HTTP/1.1")) = (start.next(), start.next(), start.next())
    else {
        return Ok(());
    };
    let mut headers = BTreeMap::new();
    loop {
        let mut line = String::new();
        if input.read_line(&mut line).await? == 0 {
            return Ok(());
        }
        if line == "\r\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.to_ascii_lowercase(), value.trim().to_owned());
        }
    }
    let mut body = vec![
        0;
        headers
            .get("content-length")
            .and_then(|len| len.parse().ok())
            .unwrap_or(0)
    ];
    input.read_exact(&mut body).await?;
    let Some(answer) = handler(Request {
        method: method.into(),
        path: path.into(),
        headers,
        body,
    }) else {
        return Ok(());
    };
    sleep(answer.delay).await;
    let mut headers = format!(
        "HTTP/1.1 {} Test\r\nContent-Length: {}\r\nConnection: close\r\n",
        answer.status,
        answer.body.len()
    );
    for (name, value) in answer.headers {
        headers.push_str(&format!("{name}: {value}\r\n"));
    }
    headers.push_str("\r\n");
    socket.write_all(headers.as_bytes()).await?;
    socket.write_all(&answer.body).await?;
    socket.shutdown().await
}

fn hash(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn upload(path: &std::path::Path) -> Record {
    let stamp = disk::stamp(path).unwrap();
    Record {
        view: Transfer::new(
            Kind::Upload,
            "conversation".into(),
            "attachment".into(),
            "upload.txt".into(),
            stamp.size,
        ),
        local: path.into(),
        hashes: vec![None; chunk_count(stamp.size, CHUNK).unwrap()],
        stamp: Some(stamp),
        chunk_size: CHUNK,
        staged: false,
        destination: None,
    }
}

fn download(folder: &std::path::Path, size: u64) -> Record {
    let target = folder.join("received.txt");
    let local = disk::create_part(&target, size).unwrap();
    Record {
        view: Transfer::new(
            Kind::Download,
            "conversation".into(),
            "attachment".into(),
            "received.txt".into(),
            size,
        ),
        local,
        hashes: vec![None; chunk_count(size, CHUNK).unwrap()],
        stamp: None,
        chunk_size: CHUNK,
        staged: false,
        destination: Some(target),
    }
}

async fn run(record: Record, api: Api) -> Vec<Record> {
    let mut reports = Vec::new();
    timeout(
        Duration::from_secs(12),
        worker::run(
            record,
            api,
            CancellationToken::new(),
            Arc::new(Priority::default()),
            |r, _| {
                reports.push(r.clone());
                Ok(())
            },
        ),
    )
    .await
    .expect("transfer timed out");
    reports
}

#[tokio::test]
async fn upload_checks_stored_hashes_after_drops_and_honors_retry_after() {
    #[derive(Default)]
    struct Fixture {
        hashes: [String; 2],
        reads: u32,
        puts: [u32; 2],
        refused_at: Option<Instant>,
    }
    let fixture = Arc::new(Mutex::new(Fixture::default()));
    let server =
        Server::new({
            let fixture = Arc::clone(&fixture);
            move |request| {
                assert_eq!(request.headers["x-session-id"], "session");
                assert_eq!(request.headers["x-raven-client-version"], "0.1.11");
                assert_eq!(request.headers["x-raven-capabilities"], "chat-v1");
                let mut f = fixture.lock().unwrap();
                if request.method == "GET" {
                    f.reads += 1;
                    if f.reads == 1 {
                        f.refused_at = Some(Instant::now());
                        return Some(Answer::new(429, "").header("Retry-After", "1"));
                    }
                    assert!(f.refused_at.unwrap().elapsed() >= Duration::from_secs(1));
                    let state = if f.hashes.iter().all(|h| !h.is_empty()) {
                        "complete"
                    } else {
                        "uploading"
                    };
                    return Some(Answer::new(200, serde_json::json!({
                    "state": state, "size": CHUNK + 19, "chunkSize": CHUNK, "hashes": f.hashes,
                }).to_string()));
                }
                let index: usize = request.path.rsplit('/').next().unwrap().parse().unwrap();
                let actual = hash(&request.body);
                assert_eq!(actual, request.headers["x-chunk-sha256"]);
                f.puts[index] += 1;
                f.hashes[index] = actual;
                if index == 0 {
                    None
                } else {
                    Some(Answer::new(200, "{}"))
                }
            }
        })
        .await;
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("upload.txt");
    fs::write(&path, vec![11; CHUNK as usize + 19]).unwrap();
    let reports = run(upload(&path), server.api("alice", "session")).await;
    assert!(reports
        .iter()
        .any(|r| r.view.waiting_for == Some(WaitingFor::Network)));
    assert_eq!(reports.last().unwrap().view.state, Status::Complete);
    let f = fixture.lock().unwrap();
    assert_eq!(f.puts, [1, 1]);
    assert!(f.reads >= 3);
}

#[tokio::test]
async fn upload_rejects_changed_source_and_a_different_stored_hash() {
    let server = Server::new(|_| {
        Some(Answer::new(
            200,
            serde_json::json!({
                "state": "complete", "size": 11, "chunkSize": CHUNK, "hashes": [hash(&[0; 11])],
            })
            .to_string(),
        ))
    })
    .await;
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("upload.txt");
    fs::write(&path, [1; 11]).unwrap();
    let reports = run(upload(&path), server.api("alice", "session")).await;
    assert_eq!(
        reports.last().unwrap().view.error.as_ref().unwrap().code,
        "changed"
    );
    let record = upload(&path);
    fs::write(&path, [1; 10]).unwrap();
    let reports = run(record, server.api("alice", "session")).await;
    assert_eq!(
        reports.last().unwrap().view.error.as_ref().unwrap().code,
        "changed"
    );
}

#[tokio::test]
async fn download_retries_sender_wait_and_corruption_without_overwriting() {
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    let asks = Arc::new(AtomicUsize::new(0));
    let server = Server::new({
        let asks = Arc::clone(&asks);
        move |_| {
            let mut answer = match asks.fetch_add(1, SeqCst) {
                0 => Answer::new(204, ""),
                1 => Answer::new(200, b"wrong".to_vec()).header("X-Chunk-SHA256", hash(b"right")),
                _ => Answer::new(200, b"right".to_vec()).header("X-Chunk-SHA256", hash(b"right")),
            };
            answer.delay = Duration::from_millis(30);
            Some(answer)
        }
    })
    .await;
    let folder = tempfile::tempdir().unwrap();
    let record = download(folder.path(), 5);
    let destination = record.destination.clone().unwrap();
    fs::write(&destination, b"existing").unwrap();
    let reports = run(record, server.api("bob", "session")).await;
    assert!(reports
        .iter()
        .any(|r| r.view.waiting_for == Some(WaitingFor::Sender)));
    let complete = &reports.last().unwrap().view;
    assert_eq!(complete.state, Status::Complete, "{complete:?}");
    let saved = complete.path.as_ref().unwrap();
    assert_eq!(saved.file_name().unwrap(), "received (1).txt");
    assert_eq!(fs::read(saved).unwrap(), b"right");
    assert_eq!(fs::read(destination).unwrap(), b"existing");
    assert_eq!(asks.load(SeqCst), 3);
}

#[tokio::test]
async fn a_slow_chunk_does_not_hold_up_the_others() {
    let server = Server::new(|request| {
        let body = vec![7; CHUNK as usize];
        let hash = hash(&body);
        let mut answer = Answer::new(200, body).header("X-Chunk-SHA256", hash);
        if request.path.ends_with("/0") {
            answer.delay = Duration::from_secs(2);
        }
        Some(answer)
    })
    .await;
    let folder = tempfile::tempdir().unwrap();
    let reports = run(
        download(folder.path(), 12 * CHUNK),
        server.api("bob", "session"),
    )
    .await;
    assert!(reports.iter().any(|r| r.view.done_bytes == 11 * CHUNK));
    assert_eq!(reports.last().unwrap().view.state, Status::Complete);
}

#[tokio::test]
async fn a_small_file_does_not_wait_for_large_ones() {
    let server = Server::new(|request| {
        if request.path.ends_with("/auth/me") {
            return Some(Answer::new(200, r#"{"user":{"id":"alice"}}"#));
        }
        if request.path.contains("large") {
            return Some(Answer::new(204, ""));
        }
        Some(Answer::new(200, b"small".to_vec()).header("X-Chunk-SHA256", hash(b"small")))
    })
    .await;
    let folder = tempfile::tempdir().unwrap();
    let account = server.account("alice");
    let engine = Transfers::new(folder.path().join("app"), None);
    engine.connect(server.api("alice", "alice")).await.unwrap();
    for index in 0..4 {
        let mut large = download(folder.path(), 17 * 1024 * 1024);
        large.view.id = format!("d:large{index}");
        large.view.attachment_id = format!("large{index}");
        engine.add(&account, large).unwrap();
    }
    engine.add(&account, download(folder.path(), 5)).unwrap();
    until(&engine, &account, "the small file to finish", |view| {
        view.size == 5 && view.state == Status::Complete
    })
    .await;
    assert_eq!(
        engine
            .list(&account)
            .iter()
            .filter(|view| view.state == Status::Queued)
            .count(),
        1
    );
}

#[tokio::test]
async fn download_gone_and_stopped_are_terminal() {
    for (status, code) in [(404, "gone"), (410, "stopped")] {
        let server = Server::new(move |_| Some(Answer::new(status, ""))).await;
        let folder = tempfile::tempdir().unwrap();
        let record = download(folder.path(), 5);
        let part = record.local.clone();
        let result = run(record, server.api("bob", "session")).await;
        assert!(!part.exists());
        assert_eq!(
            result.last().unwrap().view.error.as_ref().unwrap().code,
            code
        );
    }
}

async fn until(
    engine: &Transfers,
    account: &Account,
    expected: &str,
    mut predicate: impl FnMut(&Transfer) -> bool,
) {
    let result = timeout(Duration::from_secs(20), async {
        while !engine.list(account).iter().any(&mut predicate) {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    assert!(
        result.is_ok(),
        "expected {expected}, got {:?}",
        engine.list(account)
    );
}

#[tokio::test]
async fn restart_resumes_only_the_verified_account_and_skips_verified_bytes() {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
    let sender_ready = Arc::new(AtomicBool::new(false));
    let first_calls = Arc::new(AtomicUsize::new(0));
    let server = Server::new({
        let sender_ready = Arc::clone(&sender_ready);
        let first_calls = Arc::clone(&first_calls);
        move |request| {
            let user = &request.headers["x-session-id"];
            if request.path.ends_with("/auth/me") {
                return Some(Answer::new(
                    200,
                    serde_json::json!({ "user": { "id": user } }).to_string(),
                ));
            }
            assert_eq!(user, "alice");
            if request.path.ends_with("/0") {
                first_calls.fetch_add(1, SeqCst);
                let body = vec![7; CHUNK as usize];
                let hash = hash(&body);
                return Some(Answer::new(200, body).header("X-Chunk-SHA256", hash));
            }
            if !sender_ready.load(SeqCst) {
                return Some(Answer::new(204, ""));
            }
            Some(Answer::new(200, b"tail".to_vec()).header("X-Chunk-SHA256", hash(b"tail")))
        }
    })
    .await;
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().join("app");
    let alice = server.account("alice");
    let engine = Transfers::new(root.clone(), None);
    engine.connect(server.api("alice", "alice")).await.unwrap();
    engine
        .add(&alice, download(folder.path(), CHUNK + 4))
        .unwrap();
    until(&engine, &alice, "a checkpoint before restarting", |view| {
        view.done_bytes == CHUNK && view.waiting_for == Some(WaitingFor::Sender)
    })
    .await;
    let first_reads_before_restart = first_calls.load(SeqCst);
    engine.disconnect(alice.clone(), false).await.unwrap();
    drop(engine);

    let restarted = Transfers::new(root, None);
    let wrong = restarted
        .connect(server.api("alice", "bob"))
        .await
        .unwrap_err();
    assert_eq!(wrong.code, "denied");
    assert!(restarted.list(&alice).is_empty());
    assert!(restarted
        .connect(server.api("bob", "bob"))
        .await
        .unwrap()
        .is_empty());
    assert!(restarted.list(&alice).is_empty());
    sender_ready.store(true, SeqCst);
    let resumed = restarted
        .connect(server.api("alice", "alice"))
        .await
        .unwrap();
    assert_eq!(resumed[0].done_bytes, CHUNK);
    until(
        &restarted,
        &alice,
        "a completed download after restarting",
        |view| view.state == Status::Complete,
    )
    .await;
    assert_eq!(first_calls.load(SeqCst), first_reads_before_restart);
    let path = restarted.list(&alice)[0].path.clone().unwrap();
    assert_eq!(&fs::read(&path).unwrap()[CHUNK as usize..], b"tail");
    fs::write(path, b"edited").unwrap();
    assert!(restarted.list(&alice).is_empty());
}

#[test]
fn hostile_names_and_program_extensions() {
    assert_eq!(disk::clean_name("../elsewhere\\CON.txt. "), "_CON.txt");
    assert_eq!(disk::clean_name("x\u{202e}\u{2066}\u{0007}.exe"), "x.exe");
    assert_eq!(disk::clean_name("nul .jpg"), "_nul .jpg");
    assert_eq!(disk::clean_name("Lpt².foo"), "_Lpt².foo");
    assert_eq!(disk::clean_name(".."), "file");
    let name = disk::clean_name(&format!("{}.exe", "ح".repeat(200)));
    assert!(name.len() <= 191 && name.ends_with(".exe"));
    for name in [
        "test.ExE",
        "test.docm",
        "test.lnk",
        "test.desktop",
        "test.command",
        "test.msi",
        "test.bat ",
    ] {
        assert!(!disk::can_open(name), "{name}");
    }
    assert!(disk::can_open("report.pdf"));
}

#[test]
fn no_replace_primitive_preserves_both_files_on_collision() {
    let folder = tempfile::tempdir().unwrap();
    let part = folder.path().join("example.part");
    let final_path = folder.path().join("example");
    fs::write(&part, "new").unwrap();
    fs::write(&final_path, "existing").unwrap();
    assert_eq!(
        disk::rename_new(&part, &final_path).unwrap_err().kind(),
        std::io::ErrorKind::AlreadyExists
    );
    assert_eq!(fs::read(part).unwrap(), b"new");
    assert_eq!(fs::read(final_path).unwrap(), b"existing");
}

#[tokio::test]
async fn a_redirect_never_carries_the_session_to_another_host() {
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    let redirected = Arc::new(AtomicUsize::new(0));
    let other = Server::new({
        let redirected = Arc::clone(&redirected);
        move |_| {
            redirected.fetch_add(1, SeqCst);
            Some(Answer::new(200, ""))
        }
    })
    .await;
    let location = format!("{}/other", other.url);
    let server =
        Server::new(move |_| Some(Answer::new(302, "").header("Location", &location))).await;
    let folder = tempfile::tempdir().unwrap();
    let reports = run(download(folder.path(), 5), server.api("alice", "session")).await;
    assert_eq!(
        reports.last().unwrap().view.error.as_ref().unwrap().code,
        "network"
    );
    assert_eq!(redirected.load(SeqCst), 0);
}

#[test]
fn only_loopback_may_use_http_and_retry_after_accepts_a_date() {
    assert!(net::canonical_account(Account {
        server: "http://127.0.0.1:6977".into(),
        user_id: "bob".into()
    })
    .is_ok());
    assert!(net::canonical_account(Account {
        server: "http://example.net".into(),
        user_id: "bob".into()
    })
    .is_err());
    let mut headers = reqwest::header::HeaderMap::new();
    let date = httpdate::fmt_http_date(std::time::SystemTime::now() + Duration::from_secs(30));
    headers.insert(reqwest::header::RETRY_AFTER, date.parse().unwrap());
    assert!(net::retry_after(&headers) >= Duration::from_secs(28));
}

#[test]
fn a_waiting_file_is_found_again_after_a_restart_but_only_if_it_was_chosen() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().canonicalize().unwrap();
    let engine = Transfers::new(root.join("app"), None);
    let picked = root.join("picked.txt");
    let other = root.join("other.txt");
    let stage = super::grants::new_stage_folder(&engine.root).unwrap();
    let pasted = stage.join("pasted.txt");
    for path in [&picked, &other, &pasted] {
        fs::write(path, "hello").unwrap();
    }
    // Written by an earlier run, so nothing is in this one's memory.
    let mut grants = super::grants::Grants::load(&engine.root);
    let picked = disk::inspect(picked).unwrap();
    let pasted = disk::inspect(pasted).unwrap();
    grants.remember(&picked, false).unwrap();
    grants.remember(&pasted, true).unwrap();
    grants.save(&engine.root).unwrap();

    let paths = vec![picked.path.clone(), pasted.path.clone(), other];
    let found = super::inspect_paths(&engine, paths, false).unwrap();
    assert_eq!(
        found.iter().map(|file| &file.path).collect::<Vec<_>>(),
        [&picked.path, &pasted.path]
    );
    // Looking does not renew what may be sent: a changed file is still refused.
    fs::write(&picked.path, "hello, changed").unwrap();
    super::inspect_paths(&engine, vec![picked.path.clone()], false).unwrap();
    let grants = super::grants::Grants::load(&engine.root);
    assert_eq!(grants.source(&picked).unwrap_err().code, "changed");
    assert!(grants.source(&pasted).unwrap().1);
}
