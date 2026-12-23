use std::{
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering::Relaxed},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::{
    sync::{watch, Semaphore},
    time::Instant,
};

use crate::audio::state::{transfer_call_active, transfer_call_ping, SharedAudioEngineState};

const START_FRACTION: f64 = 0.40;
/// The call's ping above its resting value: up to the first it is steady, from the second
/// on files are in its way.
const STEADY_MS: f64 = 20.0;
const CONGESTION_MS: f64 = 50.0;
/// How much faster to go after each steady sample, and once near what was too fast before.
const CLIMB: f64 = 1.10;
const CAREFUL_CLIMB: f64 = 1.02;
const MIN_CALL_RATE: u64 = 64 * 1024;
const INITIAL_LINK_RATE: u64 = 1024 * 1024;
const CALL_SAMPLE: Duration = Duration::from_millis(200);
const PING_SAMPLE: Duration = Duration::from_secs(2);

/// How fast files may go during a call. It starts low, climbs for as long as the call's
/// ping stays where it was, and halves as soon as it does not.
#[derive(Default)]
pub struct Throttle {
    baseline: Option<f64>,
    /// Somewhat below the speed that last got in the call's way.
    limit: Option<u64>,
    rate: u64,
}

impl Throttle {
    /// `measured` is the speed outside a call, and `used` what files took since last time.
    fn update(&mut self, active: bool, busy: bool, ping: Option<f64>, measured: u64, used: u64) {
        if !active {
            *self = Self::default();
            return;
        }
        if !busy || self.baseline.is_none() {
            self.baseline = ping.or(self.baseline);
        }
        if self.rate == 0 {
            self.rate = ((measured as f64 * START_FRACTION) as u64).max(MIN_CALL_RATE);
            return;
        }
        let Some((ping, baseline)) = ping.zip(self.baseline).filter(|_| busy) else {
            return;
        };
        if ping - baseline >= CONGESTION_MS {
            if self.rate == MIN_CALL_RATE {
                // It is not the files: the network itself is slower now.
                self.baseline = Some(ping);
            }
            self.limit = Some(self.rate / 20 * 17);
            self.rate = (self.rate / 2).max(MIN_CALL_RATE);
        } else if ping - baseline < STEADY_MS {
            self.baseline = Some(baseline.min(ping));
            // A speed nobody is using proves nothing.
            if used >= self.rate / 2 {
                let near = self.limit.is_some_and(|limit| self.rate >= limit);
                let step = if near { CAREFUL_CLIMB } else { CLIMB };
                self.rate = (self.rate as f64 * step) as u64;
            }
        }
    }
}

pub struct Priority {
    call: watch::Sender<bool>,
    pub lane: Semaphore,
    jobs: AtomicUsize,
    rate: AtomicU64,
    measured: AtomicU64,
    /// Bytes let through during a call since the last ping.
    used: AtomicU64,
    pace: Mutex<Instant>,
}

impl Default for Priority {
    fn default() -> Self {
        Self {
            call: watch::channel(false).0,
            lane: Semaphore::new(1),
            jobs: AtomicUsize::new(0),
            rate: AtomicU64::new(0),
            measured: AtomicU64::new(INITIAL_LINK_RATE),
            used: AtomicU64::new(0),
            pace: Mutex::new(Instant::now()),
        }
    }
}

impl Priority {
    pub fn watch(&self) -> watch::Receiver<bool> {
        self.call.subscribe()
    }

    pub fn active(&self) -> bool {
        *self.call.borrow()
    }

    pub fn begin(&self) -> impl Drop + '_ {
        self.jobs.fetch_add(1, Relaxed);
        struct Work<'a>(&'a AtomicUsize);
        impl Drop for Work<'_> {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Relaxed);
            }
        }
        Work(&self.jobs)
    }

    pub fn observe(&self, rate: u64) {
        if !self.active() && rate > 0 {
            let _ = self.measured.fetch_update(Relaxed, Relaxed, |old| {
                Some((old.saturating_mul(3) + rate) / 4)
            });
        }
    }

    pub async fn pace(&self, bytes: usize) {
        let rate = self.rate.load(Relaxed);
        if rate == 0 {
            return;
        }
        self.used.fetch_add(bytes as u64, Relaxed);
        let until = {
            let mut next = self.pace.lock().expect("transfer pace");
            *next =
                (*next).max(Instant::now()) + Duration::from_secs_f64(bytes as f64 / rate as f64);
            *next
        };
        tokio::time::sleep_until(until).await;
    }

    pub async fn monitor(self: Arc<Self>, app: AppHandle) {
        let audio = Arc::clone(&app.state::<SharedAudioEngineState>());
        let mut throttle = Throttle::default();
        let mut last_ping = Instant::now() - PING_SAMPLE;
        let mut interval = tokio::time::interval(CALL_SAMPLE);
        loop {
            interval.tick().await;
            let active = transfer_call_active(&audio);
            let busy = self.jobs.load(Relaxed) > 0;
            let changed = active != self.active();
            if changed {
                self.used.store(0, Relaxed);
                throttle.update(active, busy, None, self.measured.load(Relaxed), 0);
                self.rate.store(throttle.rate, Relaxed);
                *self.pace.lock().expect("transfer pace") = Instant::now();
                self.call.send_replace(active);
            }
            if active && last_ping.elapsed() >= PING_SAMPLE {
                let used = self.used.swap(0, Relaxed) as f64 / last_ping.elapsed().as_secs_f64();
                last_ping = Instant::now();
                let ping = tokio::time::timeout(CALL_SAMPLE, transfer_call_ping(&audio))
                    .await
                    .ok()
                    .flatten();
                let measured = self.measured.load(Relaxed);
                throttle.update(true, busy, ping, measured, used as u64);
                self.rate.store(throttle.rate, Relaxed);
            }
        }
    }
}

pub const MAX_LANES: usize = 8;
const MIN_LANES: usize = 2;
const START_LANES: usize = 4;
/// Another connection must bring this much more to be worth keeping.
const WORTHWHILE: f64 = 1.08;
/// Samples to stay with a number of connections before trying more again.
const SETTLED: u32 = 15;

/// How many connections to use: one more for as long as each one helps, then steady.
pub struct Parallel {
    lanes: usize,
    previous: u64,
    settled: u32,
}

impl Default for Parallel {
    fn default() -> Self {
        Self {
            lanes: START_LANES,
            previous: 0,
            settled: 0,
        }
    }
}

impl Parallel {
    pub fn lanes(&self, in_call: bool) -> usize {
        if in_call {
            1
        } else {
            self.lanes
        }
    }

    pub fn sample(&mut self, rate: u64) {
        if self.settled > 0 {
            self.settled -= 1;
            self.previous = rate;
        } else if self.previous == 0 || rate as f64 > self.previous as f64 * WORTHWHILE {
            self.previous = rate;
            if self.lanes < MAX_LANES {
                self.lanes += 1;
            } else {
                self.settled = SETTLED;
            }
        } else {
            self.lanes = (self.lanes - 1).max(MIN_LANES);
            self.previous = rate;
            self.settled = SETTLED;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_climb_while_the_call_is_steady_and_give_way_when_it_is_not() {
        const MB: u64 = 1_000_000;
        let mut t = Throttle::default();
        let step = |t: &mut Throttle, ping: f64| {
            let used = t.rate;
            t.update(true, true, Some(ping), 10 * MB, used);
            t.rate
        };
        assert_eq!(step(&mut t, 30.0), 4 * MB);
        assert_eq!(step(&mut t, 35.0), 4_400_000);
        // Between the two marks it holds.
        assert_eq!(step(&mut t, 60.0), 4_400_000);
        assert_eq!(step(&mut t, 90.0), 2_200_000);
        while step(&mut t, 30.0) < 3_740_000 {}
        let near = t.rate;
        assert_eq!(step(&mut t, 30.0), (near as f64 * 1.02) as u64);

        // Not raised by a sender that sends slowly.
        let rate = t.rate;
        t.update(true, true, Some(30.0), MB, 10);
        assert_eq!(t.rate, rate);

        // A network that got slower on its own does not hold files down for good.
        for _ in 0..12 {
            step(&mut t, 200.0);
        }
        assert!(t.rate > MIN_CALL_RATE);
        t.update(false, true, None, MB, 0);
        assert_eq!(t.rate, 0);
    }

    #[test]
    fn connections_are_added_while_they_help_and_then_stay() {
        let mut p = Parallel::default();
        assert_eq!(p.lanes(false), 4);
        p.sample(100);
        p.sample(130);
        assert_eq!(p.lanes(false), 6);
        p.sample(131);
        assert_eq!(p.lanes(false), 5);
        for _ in 0..SETTLED {
            p.sample(130);
            assert_eq!(p.lanes(false), 5);
        }
        for step in 1..20 {
            p.sample(130 + step * 100);
        }
        assert_eq!(p.lanes(false), MAX_LANES);
        assert_eq!(p.lanes(true), 1);
    }
}
