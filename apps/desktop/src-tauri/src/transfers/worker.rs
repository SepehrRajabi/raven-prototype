use super::{
    disk,
    net::{self, Attempt, Failure, BLOCK},
    priority::{Parallel, Priority},
    types::*,
};
use futures_util::{stream, stream::FuturesUnordered, StreamExt};
use reqwest::{header, Method, StatusCode};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    io,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
        Arc,
    },
    time::Duration,
};
use tokio::{
    fs::{self, File},
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    time::Instant,
};
use tokio_util::sync::CancellationToken;

const HASH_HEADER: &str = "X-Chunk-SHA256";
/// How long a connection may move nothing before it counts as dead. A slow uplink shared by
/// several connections can keep one waiting for many seconds.
const STALL: Duration = Duration::from_secs(20);
/// The same once a whole chunk is handed over: the system may still be sending it.
const ANSWER: Duration = Duration::from_secs(60);
/// Longer than the server's 25 seconds of waiting for a chunk that has not arrived.
const FIRST_BYTE: Duration = Duration::from_secs(35);
const SENDER_RECHECK: Duration = Duration::from_millis(500);
const MAX_DAMAGED_RETRIES: u32 = 3;
const TICK: Duration = Duration::from_millis(250);
/// Without a byte for this long, the card says what is being waited for.
const QUIET: Duration = Duration::from_secs(3);
/// Speed is an average over this long.
const SPEED_WINDOW: Duration = Duration::from_secs(3);
/// How often the number of connections is reconsidered, and a download's progress saved.
const SAMPLE: Duration = Duration::from_secs(2);

/// How far one chunk has come, shared between its request and the loop that reports it.
#[derive(Default)]
struct Lane {
    moved: AtomicU64,
    /// Set for a download once its bytes start to arrive.
    answered: AtomicBool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Layout {
    state: String,
    size: u64,
    chunk_size: u64,
    hashes: Vec<String>,
}

fn valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

async fn hash_range(
    file: &mut File,
    offset: u64,
    length: u64,
    stop: &CancellationToken,
) -> Attempt<String> {
    file.seek(io::SeekFrom::Start(offset)).await?;
    let mut buffer = vec![0; BLOCK];
    let mut left = length;
    let mut hash = Sha256::new();
    while left > 0 {
        if stop.is_cancelled() {
            return Err(Failure::Cancelled);
        }
        let size = left.min(BLOCK as u64) as usize;
        file.read_exact(&mut buffer[..size]).await?;
        hash.update(&buffer[..size]);
        left -= size as u64;
    }
    Ok(hex(&hash.finalize()))
}

async fn source_hash(
    file: &mut File,
    record: &Record,
    index: usize,
    stop: &CancellationToken,
) -> Attempt<String> {
    disk::unchanged(&record.local, record.stamp.as_ref())?;
    let (offset, length) = record.bounds(index);
    let result = hash_range(file, offset, length, stop).await;
    disk::unchanged(&record.local, record.stamp.as_ref())?;
    result
}

async fn check_remote(
    record: &Record,
    api: &net::Api,
    stop: &CancellationToken,
) -> Attempt<Vec<Option<String>>> {
    disk::unchanged(&record.local, record.stamp.as_ref())?;
    let request = api.request(Method::GET, &net::Api::file_path(record));
    let response = tokio::time::timeout(STALL, net::send(request, stop, true))
        .await
        .map_err(|_| net::retry_network())??;
    let remote: Layout = net::json(response, stop).await?;
    if remote.state == "stopped" {
        return Err(error("stopped").into());
    }
    if remote.size != record.view.size
        || remote.chunk_size != record.chunk_size
        || remote.hashes.len() != record.hashes.len()
        || !matches!(remote.state.as_str(), "uploading" | "complete")
    {
        return Err(error("invalid").into());
    }
    let mut file = disk::open_local(&record.local, false).await?;
    let mut hashes = vec![None; remote.hashes.len()];
    for (index, hash) in remote.hashes.into_iter().enumerate() {
        if hash.is_empty() {
            if remote.state == "complete" {
                return Err(error("invalid").into());
            }
            continue;
        }
        let local = match &record.hashes[index] {
            Some(known) => known.clone(),
            None => source_hash(&mut file, record, index, stop).await?,
        };
        if !valid_hash(&hash) || !local.eq_ignore_ascii_case(&hash) {
            return Err(error("changed").into());
        }
        hashes[index] = Some(hash);
    }
    disk::unchanged(&record.local, record.stamp.as_ref())?;
    Ok(hashes)
}

async fn put_chunk(
    record: &Record,
    index: usize,
    api: &net::Api,
    stop: &CancellationToken,
    priority: Arc<Priority>,
    lane: Arc<Lane>,
) -> Attempt<String> {
    let (offset, length) = record.bounds(index);
    let mut file = disk::open_local(&record.local, false).await?;
    let hash = source_hash(&mut file, record, index, stop).await?;
    file.seek(io::SeekFrom::Start(offset)).await?;
    let input = stream::try_unfold(
        (file, length, priority, Arc::clone(&lane)),
        |(mut file, left, priority, lane)| async move {
            if left == 0 {
                return Ok(None);
            }
            let mut block = vec![0; left.min(BLOCK as u64) as usize];
            file.read_exact(&mut block).await?;
            priority.pace(block.len()).await;
            let remaining = left - block.len() as u64;
            lane.moved.fetch_add(block.len() as u64, Relaxed);
            Ok::<_, io::Error>(Some((block, (file, remaining, priority, lane))))
        },
    );
    let request = api
        .request(
            Method::PUT,
            &format!("{}/chunks/{index}", net::Api::file_path(record)),
        )
        .header(header::CONTENT_LENGTH, length)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(HASH_HEADER, &hash)
        .body(reqwest::Body::wrap_stream(input));
    let response = net::send(request, stop, true);
    tokio::pin!(response);
    let mut seen = 0;
    let mut since = Instant::now();
    let response = loop {
        tokio::select! {
            result = &mut response => break result,
            _ = tokio::time::sleep(TICK) => {
                let moved = lane.moved.load(Relaxed);
                if moved != seen {
                    seen = moved;
                    since = Instant::now();
                } else if since.elapsed() > if moved == length { ANSWER } else { STALL } {
                    break Err(net::retry_network());
                }
            }
        }
    };
    disk::unchanged(&record.local, record.stamp.as_ref())?;
    response?;
    Ok(hash)
}

async fn get_chunk(
    record: &Record,
    index: usize,
    api: &net::Api,
    stop: &CancellationToken,
    priority: &Priority,
    lane: &Lane,
) -> Attempt<String> {
    let request = api.request(
        Method::GET,
        &format!("{}/chunks/{index}", net::Api::file_path(record)),
    );
    let mut response = tokio::time::timeout(FIRST_BYTE, net::send(request, stop, false))
        .await
        .map_err(|_| net::retry_network())??;
    if response.status() == StatusCode::NO_CONTENT {
        return Err(Failure::Retry(WaitingFor::Sender, SENDER_RECHECK));
    }
    lane.answered.store(true, Relaxed);
    let expected = response
        .headers()
        .get(HASH_HEADER)
        .and_then(|header| header.to_str().ok())
        .filter(|hash| valid_hash(hash))
        .ok_or_else(damaged)?
        .to_owned();
    let (offset, length) = record.bounds(index);
    if response.content_length().is_some_and(|n| n != length) {
        return Err(damaged());
    }
    let mut file = disk::open_local(&record.local, true).await?;
    file.seek(io::SeekFrom::Start(offset)).await?;
    let received = async {
        let mut received = 0;
        let mut hash = Sha256::new();
        while let Some(block) = net::response_block(&mut response, stop, STALL).await? {
            for bytes in block.as_ref().chunks(BLOCK) {
                received += bytes.len() as u64;
                if received > length {
                    return Err(damaged());
                }
                tokio::select! {
                    _ = stop.cancelled() => return Err(Failure::Cancelled),
                    _ = priority.pace(bytes.len()) => (),
                }
                file.write_all(bytes).await?;
                hash.update(bytes);
                lane.moved.store(received, Relaxed);
            }
        }
        let actual = hex(&hash.finalize());
        if received != length || !actual.eq_ignore_ascii_case(&expected) {
            return Err(damaged());
        }
        Ok(actual)
    }
    .await;
    file.flush().await?;
    received
}

fn damaged() -> Failure {
    Failure::Fatal(damage_error())
}

async fn check_part(record: &mut Record, stop: &CancellationToken) -> Attempt<()> {
    let exists = match disk::stamp(&record.local) {
        Ok(_) => true,
        Err(err) if err.code == "missing" => false,
        Err(err) => return Err(err.into()),
    };
    if exists {
        let mut file = disk::open_local(&record.local, false).await?;
        let length = file.metadata().await?.len();
        for (index, hash) in record.hashes.iter_mut().enumerate() {
            if let Some(expected) = hash {
                let offset = index as u64 * record.chunk_size;
                let size = record.chunk_size.min(record.view.size - offset);
                if length < offset + size
                    || hash_range(&mut file, offset, size, stop).await? != *expected
                {
                    *hash = None;
                }
            }
        }
    } else {
        // The partial file may have been moved or deleted while Raven was closed.
        record.hashes.fill(None);
    }
    let parent = record.local.parent().ok_or_else(|| error("denied"))?;
    disk::check_space(parent, record.view.size - record.done())?;
    if !exists {
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&record.local)
            .await?;
    }
    Ok(())
}

fn completed_after_move(record: &Record) -> bool {
    record.done() == record.view.size
        && !record.local.try_exists().unwrap_or(true)
        && record
            .destination
            .as_ref()
            .is_some_and(|path| disk::unchanged(path, record.stamp.as_ref()).is_ok())
}

fn finalize(
    record: &mut Record,
    report: &mut impl FnMut(&Record, bool) -> Result<()>,
) -> Result<()> {
    if record.view.kind == Kind::Upload {
        disk::unchanged(&record.local, record.stamp.as_ref())?;
    } else {
        if !completed_after_move(record) {
            let target = record.destination.clone().ok_or_else(|| error("io"))?;
            // The mark follows the file through the rename.
            disk::stamp(&record.local)?;
            // Not every drive can keep the mark: exFAT has no place for it.
            let _ = disk::mark_download(&record.local);
            record.stamp = Some(disk::stamp(&record.local)?);
            for index in 0..10_000 {
                let candidate = disk::sibling(&target, index);
                if std::fs::symlink_metadata(&candidate).is_ok() {
                    continue;
                }
                record.destination = Some(candidate.clone());
                report(record, true)?;
                match disk::rename_new(&record.local, &candidate) {
                    Ok(()) => break,
                    Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
                    Err(err) => return Err(err.into()),
                }
            }
            if !completed_after_move(record) {
                return Err(error("io"));
            }
        }
        record.view.path.clone_from(&record.destination);
    }
    record.view.status(Status::Complete);
    record.view.done_bytes = record.view.size;
    report(record, true)?;
    if record.staged {
        let _ = disk::remove_stage(&record.local);
    }
    Ok(())
}

pub async fn run(
    mut record: Record,
    api: net::Api,
    stop: CancellationToken,
    priority: Arc<Priority>,
    mut report: impl FnMut(&Record, bool) -> Result<()>,
) {
    if let Err(Failure::Fatal(err)) =
        transfer(&mut record, &api, &stop, &priority, &mut report).await
    {
        if record.over(&err.code) {
            // The rest will never come, so what arrived is of no use.
            let _ = disk::remove(&record.local);
        }
        record.view.status(Status::Failed);
        record.view.error = Some(err);
        let _ = report(&record, true);
    }
}

async fn transfer(
    record: &mut Record,
    api: &net::Api,
    stop: &CancellationToken,
    priority: &Arc<Priority>,
    report: &mut impl FnMut(&Record, bool) -> Result<()>,
) -> Attempt<()> {
    let _busy = priority.begin();
    let mut call = priority.watch();
    let upload = record.view.kind == Kind::Upload;
    if record.hashes.is_empty() {
        record
            .hashes
            .resize(chunk_count(record.view.size, record.chunk_size)?, None);
    }
    if upload {
        // A new job verifies the server's hashes against disk once. Retries can use
        // the hashes already verified by this job while the source stamp still matches.
        record.hashes.fill(None);
    } else {
        if completed_after_move(record) {
            return Ok(finalize(record, report)?);
        }
        check_part(record, stop).await?;
        record.view.done_bytes = record.done();
    }
    let spec = Arc::new(Record {
        hashes: Vec::new(),
        ..record.clone()
    });
    let mut refresh = upload;
    let mut retries = 0;
    let mut damage: HashMap<usize, u32> = HashMap::new();
    let mut parallel = Parallel::default();
    // Connections run on their own: one that finishes takes the next chunk at once, and one
    // that fails puts its chunk back without disturbing the others.
    let mut pending: VecDeque<usize> = VecDeque::new();
    let mut lanes: BTreeMap<usize, Arc<Lane>> = BTreeMap::new();
    let mut flying = FuturesUnordered::new();
    let mut hold: Option<Instant> = None;
    let mut batch = stop.child_token();
    let mut in_call = *call.borrow_and_update();
    let mut fatal: Option<TransferError> = None;
    let mut switching = false;
    // Starting, or starting again after a pause: until then the card keeps what it said.
    let mut starting = true;
    let mut meter = Meter::default();
    let mut saved = record.done();
    let mut tick = tokio::time::interval(TICK);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        if flying.is_empty() {
            if stop.is_cancelled() {
                return Err(Failure::Cancelled);
            }
            if let Some(err) = fatal {
                return Err(err.into());
            }
            if switching {
                switching = false;
                starting = true;
                in_call = *call.borrow_and_update();
                batch = stop.child_token();
                // A cancelled PUT may already have reached the server.
                refresh = upload;
                pending.clear();
            }
            if let Some(until) = hold.take() {
                starting = true;
                waiting(record, WaitingFor::Network, report)?;
                tokio::select! {
                    _ = stop.cancelled() => return Err(Failure::Cancelled),
                    _ = wait(until.saturating_duration_since(Instant::now())) => (),
                }
                refresh = upload;
                pending.clear();
            }
            if refresh {
                match check_remote(record, api, stop).await {
                    Ok(hashes) => {
                        record.hashes = hashes;
                        record.view.done_bytes = record.done();
                        refresh = false;
                    }
                    Err(Failure::Retry(_, requested)) => {
                        hold = Some(Instant::now() + net::backoff(retries, requested));
                        retries = retries.saturating_add(1);
                        continue;
                    }
                    Err(err) => return Err(err),
                }
            }
            if pending.is_empty() {
                pending = (0..record.hashes.len())
                    .filter(|&index| record.hashes[index].is_none())
                    .collect();
            }
            if pending.is_empty() {
                if !upload {
                    let file = disk::open_local(&record.local, true).await?;
                    file.sync_all().await?;
                }
                return Ok(finalize(record, report)?);
            }
            if starting {
                starting = false;
                meter.start(record.done());
                if retries == 0 {
                    record.view.status(Status::Running);
                    record.view.slowed = in_call;
                    report(record, false)?;
                } else {
                    // Trying again after an outage: it runs once something moves.
                    meter.moved_at = None;
                }
            }
        }

        let open = hold.is_none() && fatal.is_none() && !switching && !stop.is_cancelled();
        while open && flying.len() < parallel.lanes(in_call) {
            let Some(index) = pending.pop_front() else {
                break;
            };
            let lane = Arc::new(Lane::default());
            lanes.insert(index, Arc::clone(&lane));
            let spec = Arc::clone(&spec);
            let batch = batch.clone();
            let priority = Arc::clone(priority);
            flying.push(async move {
                let result = async {
                    let _turn = if in_call {
                        Some(tokio::select! {
                            _ = batch.cancelled() => return Err(Failure::Cancelled),
                            turn = priority.lane.acquire() => turn.map_err(|_| Failure::Cancelled)?,
                        })
                    } else {
                        None
                    };
                    if upload {
                        put_chunk(&spec, index, api, &batch, Arc::clone(&priority), lane).await
                    } else {
                        let result = get_chunk(&spec, index, api, &batch, &priority, &lane).await;
                        if let Err(Failure::Retry(WaitingFor::Sender, delay)) = &result {
                            tokio::select! {
                                _ = batch.cancelled() => (),
                                _ = wait(*delay) => (),
                            }
                        }
                        result
                    }
                }
                .await;
                (index, result)
            });
        }

        tokio::select! {
            _ = call.changed(), if !switching && fatal.is_none() => {
                switching = true;
                batch.cancel();
            }
            _ = tokio::time::sleep_until(hold.unwrap_or_else(Instant::now)), if hold.is_some() && !flying.is_empty() => {
                hold = None;
            }
            _ = tick.tick() => {
                let moving: u64 = lanes.values().map(|lane| lane.moved.load(Relaxed)).sum();
                record.view.done_bytes = (record.done() + moving).min(record.view.size);
                if meter.quiet(record.view.done_bytes) {
                    let asking = !upload && retries == 0 && lanes.values().all(|lane| !lane.answered.load(Relaxed));
                    waiting(record, if asking { WaitingFor::Sender } else { WaitingFor::Network }, report)?;
                } else {
                    if record.view.state != Status::Running {
                        record.view.status(Status::Running);
                        record.view.slowed = in_call;
                    }
                    record.view.bytes_per_second = meter.speed();
                    report(record, false)?;
                }
                if let Some(rate) = meter.sample() {
                    if !in_call && !switching && hold.is_none() && !pending.is_empty() {
                        priority.observe(rate);
                        parallel.sample(rate);
                    }
                    let done = record.done();
                    if !upload && done != saved {
                        saved = done;
                        report(record, true)?;
                    }
                }
            }
            Some((index, result)) = flying.next() => {
                lanes.remove(&index);
                match result {
                    Ok(hash) => {
                        record.hashes[index] = Some(hash);
                        retries = 0;
                    }
                    Err(Failure::Cancelled) => pending.push_front(index),
                    Err(Failure::Retry(WaitingFor::Sender, _)) => {
                        pending.push_front(index);
                        retries = 0;
                        // The server says so itself: no need to wait for the quiet to show.
                        if lanes.values().all(|lane| !lane.answered.load(Relaxed)) {
                            meter.moved_at = None;
                            waiting(record, WaitingFor::Sender, report)?;
                        }
                    }
                    Err(Failure::Retry(WaitingFor::Network, requested)) => {
                        pending.push_front(index);
                        let until = Instant::now() + net::backoff(retries, requested);
                        hold = Some(hold.map_or(until, |old| old.max(until)));
                        retries = retries.saturating_add(1);
                    }
                    Err(Failure::Fatal(err)) => {
                        let tries = damage.entry(index).or_default();
                        if err == damage_error() && *tries < MAX_DAMAGED_RETRIES {
                            *tries += 1;
                            pending.push_front(index);
                        } else if fatal.is_none() {
                            fatal = Some(err);
                            batch.cancel();
                        }
                    }
                }
            }
        }
    }
}

fn waiting(
    record: &mut Record,
    reason: WaitingFor,
    report: &mut impl FnMut(&Record, bool) -> Result<()>,
) -> Result<()> {
    if record.view.state != Status::Waiting || record.view.waiting_for != Some(reason) {
        record.view.status(Status::Waiting);
        record.view.waiting_for = Some(reason);
        report(record, false)?;
    }
    Ok(())
}

/// Watches how fast bytes move, whichever connection carries them.
#[derive(Default)]
struct Meter {
    points: VecDeque<(Instant, u64)>,
    total: u64,
    last: u64,
    moved_at: Option<Instant>,
    sampled: Option<(Instant, u64)>,
}

impl Meter {
    fn start(&mut self, done: u64) {
        let now = Instant::now();
        self.points.clear();
        self.last = done;
        self.moved_at = Some(now);
        self.sampled = Some((now, self.total));
    }

    /// Takes the bytes done so far. True when none have come for a while.
    fn quiet(&mut self, done: u64) -> bool {
        let now = Instant::now();
        // A failed chunk takes its bytes back, which is not movement.
        if done > self.last {
            self.total += done - self.last;
            self.moved_at = Some(now);
        }
        self.last = done;
        self.points.push_back((now, self.total));
        while self
            .points
            .front()
            .is_some_and(|(at, _)| now - *at > SPEED_WINDOW)
        {
            self.points.pop_front();
        }
        self.moved_at.is_none_or(|at| now - at > QUIET)
    }

    fn speed(&self) -> u64 {
        match (self.points.front(), self.points.back()) {
            (Some((from, before)), Some((to, after))) if to > from => {
                ((after - before) as f64 / (*to - *from).as_secs_f64()) as u64
            }
            _ => 0,
        }
    }

    /// The speed since the last sample, once that is long enough ago to mean something.
    fn sample(&mut self) -> Option<u64> {
        let (at, before) = self.sampled?;
        let elapsed = at.elapsed();
        if elapsed < SAMPLE {
            return None;
        }
        self.sampled = Some((Instant::now(), self.total));
        Some(((self.total - before) as f64 / elapsed.as_secs_f64()) as u64).filter(|rate| *rate > 0)
    }
}

fn damage_error() -> TransferError {
    TransferError {
        code: "io".into(),
        message: "Part of the file arrived damaged. Try downloading it again.".into(),
        retry_after_seconds: None,
    }
}

pub async fn wait(mut delay: Duration) {
    // Avoid overflowing Instant if a server sends an extreme Retry-After.
    while !delay.is_zero() {
        let slice = delay.min(Duration::from_secs(3600));
        tokio::time::sleep(slice).await;
        delay -= slice;
    }
}
