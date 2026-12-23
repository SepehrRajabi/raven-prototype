use super::{
    disk, grants,
    net::{self, Api, Failure},
    priority::Priority,
    types::*,
    worker,
};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager as _};
use tokio::{sync::Mutex as AsyncMutex, task::JoinHandle, time::Instant};
use tokio_util::sync::CancellationToken;

const MAX_UPLOADS: usize = 2;
const MAX_DOWNLOADS: usize = 3;
/// Files up to this size may start beside the ones above, so a document does not wait for
/// a large video to finish.
const SMALL: u64 = 16 * 1024 * 1024;
const EXTRA_SMALL: usize = 2;
const EVENT_INTERVAL: Duration = Duration::from_millis(250);

#[derive(Default, Serialize, Deserialize)]
struct Book {
    records: BTreeMap<String, Record>,
    #[serde(default)]
    stops: Vec<PendingStop>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
struct PendingStop {
    conversation: String,
    attachment: String,
}

impl Book {
    fn load(root: &Path, folder: &Path) -> Self {
        let Some(value) = disk::read_json::<serde_json::Value>(&folder.join("transfers.json"))
        else {
            return Self::default();
        };
        let mut book = Self::default();
        if let Some(records) = value.get("records").and_then(serde_json::Value::as_object) {
            for (id, value) in records {
                let Ok(mut record) = serde_json::from_value::<Record>(value.clone()) else {
                    continue;
                };
                let view = &record.view;
                if id != &view.id
                    || !valid_id(&view.attachment_id)
                    || !valid_id(&view.conversation_id)
                    || !chunk_count(view.size, record.chunk_size)
                        .is_ok_and(|count| record.hashes.is_empty() || record.hashes.len() == count)
                    || !record.local.is_absolute()
                    || (record.staged
                        && !(grants::is_staged(root, &record.local)
                            || (view.state == Status::Complete
                                && grants::is_stage_path(root, &record.local))))
                    || (view.kind == Kind::Download
                        && !record.destination.as_ref().is_some_and(|path| {
                            path.is_absolute()
                                && path.parent() == record.local.parent()
                                && record.local.extension().is_some_and(|ext| ext == "part")
                        }))
                {
                    continue;
                }
                if (record.view.error.as_ref()).is_some_and(|error| record.over(&error.code)) {
                    continue;
                }
                if record.view.state.scheduled() {
                    record.view.status(Status::Queued);
                }
                book.records.insert(id.clone(), record);
            }
        }
        if let Some(stops) = value.get("stops").and_then(serde_json::Value::as_array) {
            book.stops = stops
                .iter()
                .filter_map(|entry| serde_json::from_value::<PendingStop>(entry.clone()).ok())
                .filter(|stop| valid_id(&stop.conversation) && valid_id(&stop.attachment))
                .collect();
        }
        book
    }

    fn save(&self, folder: &Path) -> Result<()> {
        disk::write_json(&folder.join("transfers.json"), self)
    }

    fn list(&self) -> Vec<Transfer> {
        self.records
            .values()
            .filter(|record| visible(record))
            .map(|record| record.view.clone())
            .collect()
    }
}

fn visible(record: &Record) -> bool {
    record.view.kind != Kind::Download
        || record.view.state != Status::Complete
        || record
            .view
            .path
            .as_ref()
            .is_some_and(|path| disk::unchanged(path, record.stamp.as_ref()).is_ok())
}

struct Job {
    stop: CancellationToken,
    task: JoinHandle<()>,
    kind: Kind,
}

struct Session {
    api: Api,
    folder: PathBuf,
    book: Book,
    verified: bool,
    stop: CancellationToken,
    verifier: Option<JoinHandle<()>>,
    stopper: Option<JoinHandle<()>>,
    jobs: HashMap<String, Job>,
    suspended: HashSet<String>,
    last_event: HashMap<String, Instant>,
}

impl Session {
    fn matches(&self, account: &Account) -> bool {
        self.verified && &self.api.account == account
    }

    fn record(&self, id: &str) -> Result<&Record> {
        self.book.records.get(id).ok_or_else(|| error("gone"))
    }
}

pub struct Transfers {
    app: Option<AppHandle>,
    pub root: PathBuf,
    pub priority: Arc<Priority>,
    // Commands serialize account changes and wait for old jobs to stop before starting new ones.
    pub commands: AsyncMutex<()>,
    active: Mutex<Option<Session>>,
}

impl Transfers {
    pub fn new(root: PathBuf, app: Option<AppHandle>) -> Arc<Self> {
        Arc::new(Self {
            app,
            root,
            priority: Arc::new(Priority::default()),
            commands: AsyncMutex::new(()),
            active: Mutex::new(None),
        })
    }

    fn emit(&self, views: Vec<Transfer>) {
        if let Some(window) = self
            .app
            .as_ref()
            .and_then(|app| app.get_webview_window("main"))
        {
            use tauri::Emitter;
            let _ = window.emit("transfers:changed", views);
        }
    }

    fn remove_event(&self, id: &str) {
        if let Some(window) = self
            .app
            .as_ref()
            .and_then(|app| app.get_webview_window("main"))
        {
            use tauri::Emitter;
            let _ = window.emit("transfers:removed", serde_json::json!({ "id": id }));
        }
    }

    pub async fn connect(self: &Arc<Self>, api: Api) -> Result<Vec<Transfer>> {
        let _command = self.commands.lock().await;
        {
            let active = self.active.lock().expect("transfer session");
            if let Some(session) = active.as_ref().filter(|s| s.api.same_session(&api)) {
                return Ok(if session.verified {
                    session.book.list()
                } else {
                    Vec::new()
                });
            }
        }
        self.end(None).await;
        let stop = CancellationToken::new();
        let verified = match api.verify(&stop).await {
            Ok(()) => true,
            Err(Failure::Retry(_, _)) => false,
            Err(Failure::Fatal(err)) => return Err(err),
            Err(Failure::Cancelled) => return Err(error("network")),
        };
        let folder = disk::account_dir(&self.root, &api.account);
        let book = Book::load(&self.root, &folder);
        let views = if verified { book.list() } else { Vec::new() };
        let mut active = self.active.lock().expect("transfer session");
        let mut session = Session {
            api,
            folder,
            book,
            verified,
            stop,
            verifier: None,
            stopper: None,
            jobs: HashMap::new(),
            last_event: HashMap::new(),
            suspended: HashSet::new(),
        };
        if verified {
            self.pump(&mut session);
        } else {
            let owner = Arc::clone(self);
            let api = session.api.clone();
            let stop = session.stop.clone();
            session.verifier = Some(tokio::spawn(async move {
                let mut tries = 0;
                while !stop.is_cancelled() {
                    match api.verify(&stop).await {
                        Ok(()) => {
                            let mut active = owner.active.lock().expect("transfer session");
                            if let Some(session) =
                                active.as_mut().filter(|s| s.api.same_session(&api))
                            {
                                session.verified = true;
                                owner.emit(session.book.list());
                                owner.pump(session);
                            }
                            return;
                        }
                        Err(Failure::Retry(_, delay)) => {
                            tokio::select! {
                                _ = stop.cancelled() => return,
                                _ = worker::wait(net::backoff(tries, delay)) => (),
                            }
                            tries = tries.saturating_add(1);
                        }
                        Err(_) => return,
                    }
                }
            }));
        }
        *active = Some(session);
        Ok(views)
    }

    async fn end(&self, account: Option<&Account>) {
        let old = {
            let mut active = self.active.lock().expect("transfer session");
            if active
                .as_ref()
                .is_some_and(|s| account.is_none_or(|account| account == &s.api.account))
            {
                active.take()
            } else {
                None
            }
        };
        if let Some(old) = old {
            old.stop.cancel();
            for job in old.jobs.into_values() {
                let _ = job.task.await;
            }
            if let Some(task) = old.stopper {
                let _ = task.await;
            }
            if let Some(task) = old.verifier {
                let _ = task.await;
            }
            // Downloads note their progress only every few seconds.
            let _ = old.book.save(&old.folder);
        }
    }

    pub async fn disconnect(&self, account: Account, forget: bool) -> Result<()> {
        let _command = self.commands.lock().await;
        self.end(Some(&account)).await;
        if forget {
            let folder = disk::account_dir(&self.root, &account);
            for record in Book::load(&self.root, &folder).records.values() {
                if record.staged && grants::is_staged(&self.root, &record.local) {
                    disk::remove_stage(&record.local)?;
                } else if record.view.kind == Kind::Download
                    && record.view.state != Status::Complete
                {
                    disk::remove(&record.local)?;
                }
            }
            disk::remove(&folder.join("transfers.json"))?;
        }
        Ok(())
    }

    pub fn list(&self, account: &Account) -> Vec<Transfer> {
        self.active
            .lock()
            .expect("transfer session")
            .as_ref()
            .filter(|s| s.matches(account))
            .map(|s| s.book.list())
            .unwrap_or_default()
    }

    pub fn saved_stages(&self) -> HashSet<PathBuf> {
        std::fs::read_dir(self.root.join("transfers"))
            .into_iter()
            .flatten()
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .flat_map(|entry| Book::load(&self.root, &entry.path()).records.into_values())
            .filter(|record| record.staged && record.view.state != Status::Complete)
            .map(|record| record.local)
            .collect()
    }

    pub fn require(&self, account: &Account) -> Result<()> {
        if self
            .active
            .lock()
            .expect("transfer session")
            .as_ref()
            .is_some_and(|s| s.matches(account))
        {
            Ok(())
        } else {
            Err(error("denied"))
        }
    }

    pub fn existing(&self, account: &Account, id: &str) -> Option<Transfer> {
        self.active
            .lock()
            .expect("transfer session")
            .as_ref()
            .filter(|s| s.matches(account))?
            .book
            .records
            .get(id)
            .filter(|record| visible(record))
            .map(|r| r.view.clone())
    }

    pub fn add(self: &Arc<Self>, account: &Account, record: Record) -> Result<Transfer> {
        let mut active = self.active.lock().expect("transfer session");
        let session = active
            .as_mut()
            .filter(|s| s.matches(account))
            .ok_or_else(|| error("denied"))?;
        let view = record.view.clone();
        let old = session.book.records.insert(view.id.clone(), record);
        if let Err(err) = session.book.save(&session.folder) {
            session.book.records.remove(&view.id);
            if let Some(old) = old {
                session.book.records.insert(old.view.id.clone(), old);
            }
            return Err(err);
        }
        self.emit(vec![view.clone()]);
        self.pump(session);
        Ok(view)
    }

    fn report(&self, record: &Record, save: bool) -> Result<()> {
        let mut active = self.active.lock().expect("transfer session");
        let session = active.as_mut().ok_or_else(|| error("denied"))?;
        let id = &record.view.id;
        let old = session
            .book
            .records
            .get_mut(id)
            .ok_or_else(|| error("gone"))?;
        let state_changed = record.view.state != old.view.state;
        *old = record.clone();
        if old.view.state == Status::Complete {
            old.hashes = Vec::new();
        }
        if state_changed
            || session
                .last_event
                .get(id)
                .is_none_or(|time| time.elapsed() >= EVENT_INTERVAL)
        {
            session.last_event.insert(id.clone(), Instant::now());
            self.emit(vec![record.view.clone()]);
        }
        if save {
            session.book.save(&session.folder)?;
        }
        Ok(())
    }

    fn pump(self: &Arc<Self>, session: &mut Session) {
        if !session.verified {
            return;
        }
        for (kind, max) in [(Kind::Upload, MAX_UPLOADS), (Kind::Download, MAX_DOWNLOADS)] {
            let mut running = session.jobs.values().filter(|job| job.kind == kind).count();
            let mut ready = session
                .book
                .records
                .values()
                .filter(|record| {
                    record.view.kind == kind
                        && record.view.state.scheduled()
                        && !session.jobs.contains_key(&record.view.id)
                        && !session.suspended.contains(&record.view.id)
                })
                .cloned()
                .collect::<Vec<_>>();
            ready.sort_by_key(|record| record.view.size);
            for record in ready {
                let slots = max
                    + if record.view.size <= SMALL {
                        EXTRA_SMALL
                    } else {
                        0
                    };
                if running >= slots {
                    break;
                }
                running += 1;
                let id = record.view.id.clone();
                let stop = session.stop.child_token();
                let owner = Arc::clone(self);
                let priority = Arc::clone(&self.priority);
                let token = stop.clone();
                let api = session.api.clone();
                let task_id = id.clone();
                let task = tokio::spawn(async move {
                    worker::run(record, api.clone(), token, priority, |record, save| {
                        owner.report(record, save)
                    })
                    .await;
                    let mut active = owner.active.lock().expect("transfer session");
                    if let Some(session) = active.as_mut().filter(|s| s.api.same_session(&api)) {
                        session.jobs.remove(&task_id);
                        owner.pump(session);
                    }
                });
                session.jobs.insert(id, Job { stop, task, kind });
            }
        }
        if session.stopper.is_none() && !session.book.stops.is_empty() {
            let owner = Arc::clone(self);
            let stop = session.stop.clone();
            let api = session.api.clone();
            session.stopper = Some(tokio::spawn(async move {
                owner.send_stops(api, stop).await;
            }));
        }
    }

    async fn send_stops(self: Arc<Self>, api: Api, cancel: CancellationToken) {
        let mut tries = 0_u32;
        loop {
            let stop = {
                let mut active = self.active.lock().expect("transfer session");
                let Some(session) = active.as_mut().filter(|s| s.api.same_session(&api)) else {
                    return;
                };
                let Some(stop) = session.book.stops.first() else {
                    session.stopper = None;
                    return;
                };
                stop.clone()
            };
            let path = format!(
                "/v1/chat/conversations/{}/attachments/{}/file/stop",
                stop.conversation, stop.attachment
            );
            match net::send(
                api.request(Method::POST, &path)
                    .timeout(Duration::from_secs(5)),
                &cancel,
                true,
            )
            .await
            {
                Err(Failure::Cancelled) => return,
                Err(Failure::Retry(_, delay)) => {
                    tokio::select! {
                        _ = cancel.cancelled() => return,
                        _ = worker::wait(net::backoff(tries, delay)) => (),
                    }
                    tries = tries.saturating_add(1);
                }
                Err(Failure::Fatal(err)) if err.code == "denied" => {
                    // Keep it for a later sign-in with a fresh token.
                    let mut active = self.active.lock().expect("transfer session");
                    if let Some(session) = active.as_mut().filter(|s| s.api.same_session(&api)) {
                        session.stopper = None;
                    }
                    return;
                }
                _ => {
                    let mut active = self.active.lock().expect("transfer session");
                    let Some(session) = active.as_mut().filter(|s| s.api.same_session(&api)) else {
                        return;
                    };
                    session.book.stops.retain(|entry| entry != &stop);
                    let _ = session.book.save(&session.folder);
                    tries = 0;
                }
            }
        }
    }

    async fn stop_job(&self, id: &str) -> Result<()> {
        let task = {
            let mut active = self.active.lock().expect("transfer session");
            let session = active
                .as_mut()
                .filter(|s| s.verified)
                .ok_or_else(|| error("denied"))?;
            session.record(id)?;
            session.suspended.insert(id.into());
            session.jobs.remove(id).map(|job| {
                job.stop.cancel();
                job.task
            })
        };
        if let Some(task) = task {
            let _ = task.await;
        }
        Ok(())
    }

    pub async fn set_paused(self: &Arc<Self>, id: String, paused: bool) -> Result<Transfer> {
        let _command = self.commands.lock().await;
        if paused {
            self.stop_job(&id).await?;
        }
        let mut active = self.active.lock().expect("transfer session");
        let session = active
            .as_mut()
            .filter(|s| s.verified)
            .ok_or_else(|| error("denied"))?;
        session.suspended.remove(&id);
        let record = session
            .book
            .records
            .get_mut(&id)
            .ok_or_else(|| error("gone"))?;
        let state = record.view.state;
        if (paused && state.scheduled())
            || (!paused && matches!(state, Status::Paused | Status::Failed))
        {
            record.view.status(if paused {
                Status::Paused
            } else {
                Status::Queued
            });
        }
        let view = record.view.clone();
        let saved = session.book.save(&session.folder);
        if state != view.state {
            self.emit(vec![view.clone()]);
        }
        self.pump(session);
        saved?;
        Ok(view)
    }

    pub async fn cancel(self: &Arc<Self>, id: String) -> Result<()> {
        let _command = self.commands.lock().await;
        self.stop_job(&id).await?;
        let mut active = self.active.lock().expect("transfer session");
        let session = active
            .as_mut()
            .filter(|s| s.verified)
            .ok_or_else(|| error("denied"))?;
        session.suspended.remove(&id);
        let record = session
            .book
            .records
            .remove(&id)
            .ok_or_else(|| error("gone"))?;
        let stop = (record.view.kind == Kind::Upload).then(|| PendingStop {
            conversation: record.view.conversation_id.clone(),
            attachment: record.view.attachment_id.clone(),
        });
        if let Some(stop) = &stop {
            session.book.stops.push(stop.clone());
        }
        if let Err(err) = session.book.save(&session.folder) {
            session.book.records.insert(id, record);
            if stop.is_some() {
                session.book.stops.pop();
            }
            self.pump(session);
            return Err(err);
        }
        self.remove_event(&id);
        self.pump(session);
        if record.staged {
            disk::remove_stage(&record.local)?;
        } else if record.view.kind == Kind::Download && record.view.state != Status::Complete {
            disk::remove(&record.local)?;
        }
        Ok(())
    }

    pub fn saved_file(&self, id: &str, opening: bool) -> Result<PathBuf> {
        let active = self.active.lock().expect("transfer session");
        let session = active
            .as_ref()
            .filter(|s| s.verified)
            .ok_or_else(|| error("denied"))?;
        let record = session.record(id)?;
        let path = record.view.path.as_ref().ok_or_else(|| error("gone"))?;
        disk::unchanged(path, record.stamp.as_ref())?;
        if opening
            && (!disk::can_open(&record.view.name)
                || !path
                    .file_name()
                    .is_some_and(|name| disk::can_open(&name.to_string_lossy())))
        {
            return Err(error("not-allowed"));
        }
        #[cfg(unix)]
        if opening {
            use std::os::unix::fs::PermissionsExt;
            if std::fs::metadata(path)?.permissions().mode() & 0o111 != 0 {
                return Err(error("not-allowed"));
            }
        }
        Ok(path.clone())
    }
}
