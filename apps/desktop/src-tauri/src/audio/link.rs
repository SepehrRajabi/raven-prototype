//! Watches the voice connection while it is up.
//!
//! Two things LiveKit does not tell us in time:
//!
//! - **Silence from the server.** The SDK takes about 15 s to call a dead connection dead,
//!   and until then someone goes on talking to nobody. [`LinkStall`] notices within a few
//!   seconds that nothing arrives, or that nothing we send is answered any more, so the
//!   interface can say so.
//! - **A full uplink.** Voice and video share the user's upload. When it fills up, packets
//!   queue and the voice arrives late. [`UplinkGovernor`] notices the queue and gives way in
//!   order: the picture first, the voice only when that was not enough.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use livekit::prelude::Room;
use livekit::webrtc::stats::RtcStats;
use livekit::ConnectionState;
use tauri::AppHandle;

const SAMPLE_INTERVAL: Duration = Duration::from_secs(1);
/// A stats read that takes longer is skipped; the next one tells the same story.
const SAMPLE_TIMEOUT: Duration = Duration::from_millis(900);

/// How long nothing may arrive while something did every second (people are talking).
const STALL_AFTER_FLOW: Duration = Duration::from_secs(3);
/// The same in a quiet room, where only ICE checks arrive, about every 2.5 s.
const STALL_WHEN_QUIET: Duration = Duration::from_secs(7);
/// How long nothing we send may go unanswered. Answers are few (an ICE check about every
/// 2.5 s, a report about every 5), and a lossy link loses some of them.
const STALL_UNANSWERED: Duration = Duration::from_secs(8);
/// Steady seconds before a connection counts as flowing.
const FLOW_SAMPLES: u32 = 5;

/// Tells when a count that should keep growing stopped.
#[derive(Debug)]
struct StallDetector {
    after_flow: Duration,
    when_quiet: Duration,
    last_total: Option<u64>,
    last_arrival: Option<Instant>,
    steady: u32,
    flowing: bool,
    stalled: bool,
}

impl StallDetector {
    fn new(after_flow: Duration, when_quiet: Duration) -> Self {
        Self {
            after_flow,
            when_quiet,
            last_total: None,
            last_arrival: None,
            steady: 0,
            flowing: false,
            stalled: false,
        }
    }

    /// Feed the running total. Returns the new state when it changes.
    fn observe(&mut self, now: Instant, total: u64) -> Option<bool> {
        let arrived = self.last_total != Some(total);
        self.last_total = Some(total);
        if arrived || self.last_arrival.is_none() {
            self.steady = if arrived { self.steady + 1 } else { 0 };
            self.flowing = self.steady >= FLOW_SAMPLES;
            self.last_arrival = Some(now);
            if std::mem::take(&mut self.stalled) {
                return Some(false);
            }
            return None;
        }
        self.steady = 0;
        let limit = if self.flowing {
            self.after_flow
        } else {
            self.when_quiet
        };
        let quiet = self
            .last_arrival
            .map_or(Duration::ZERO, |at| now.duration_since(at));
        if !self.stalled && quiet >= limit {
            self.stalled = true;
            return Some(true);
        }
        None
    }
}

/// The two ways a connection dies before LiveKit says so.
#[derive(Debug)]
pub struct LinkStall {
    /// Nothing arrives: the user hears nobody.
    incoming: StallDetector,
    /// Nothing is answered: others still come through, but nobody hears the user.
    outgoing: StallDetector,
}

impl Default for LinkStall {
    fn default() -> Self {
        Self {
            incoming: StallDetector::new(STALL_AFTER_FLOW, STALL_WHEN_QUIET),
            outgoing: StallDetector::new(STALL_UNANSWERED, STALL_UNANSWERED),
        }
    }
}

impl LinkStall {
    /// Returns the new state when it changes.
    pub fn observe(&mut self, now: Instant, received: u64, answers: u64) -> Option<bool> {
        let before = self.incoming.stalled || self.outgoing.stalled;
        self.incoming.observe(now, received);
        self.outgoing.observe(now, answers);
        let after = self.incoming.stalled || self.outgoing.stalled;
        (before != after).then_some(after)
    }
}

/// How much of the uplink Raven allows itself.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
pub enum UplinkLevel {
    #[default]
    Full = 0,
    /// The picture and shared sound are cut down so the voice has room.
    SpareVideo = 1,
    /// The voice is cut down too.
    SpareVoice = 2,
}

impl UplinkLevel {
    pub fn spares_video(self) -> bool {
        self >= Self::SpareVideo
    }

    pub fn spares_voice(self) -> bool {
        self >= Self::SpareVoice
    }
}

/// The level in force, shared by both engines. Read when a track is published.
#[derive(Clone, Debug, Default)]
pub struct SharedUplinkLevel(Arc<AtomicU8>);

impl SharedUplinkLevel {
    pub fn get(&self) -> UplinkLevel {
        match self.0.load(Ordering::Acquire) {
            0 => UplinkLevel::Full,
            1 => UplinkLevel::SpareVideo,
            _ => UplinkLevel::SpareVoice,
        }
    }

    pub fn set(&self, level: UplinkLevel) {
        self.0.store(level as u8, Ordering::Release);
    }
}

/// A round trip this much above the link's own is packets waiting in a queue.
const QUEUE_MS: f64 = 200.0;
/// Loss a queue that drops instead of waiting shows as. Ordinary radio loss stays below it.
const HEAVY_LOSS: f64 = 0.15;
/// The link's own round trip is the lowest seen in this window, so a new route is learnt.
const BASELINE_WINDOW: Duration = Duration::from_secs(60);
const BAD_BEFORE_STEP: Duration = Duration::from_secs(3);
/// Time a change gets to show in the round trip before the next one.
const SETTLE: Duration = Duration::from_secs(6);
const GOOD_BEFORE_RAISE: Duration = Duration::from_secs(60);
const GOOD_BEFORE_RAISE_MAX: Duration = Duration::from_secs(600);
/// Trouble this soon after a raise means the raise caused it.
const RELAPSE: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct UplinkSample {
    pub round_trip_ms: Option<f64>,
    /// Share of our packets the server missed lately, 0 to 1.
    pub loss: f64,
}

#[derive(Debug)]
pub struct UplinkGovernor {
    level: UplinkLevel,
    round_trips: VecDeque<(Instant, f64)>,
    bad_since: Option<Instant>,
    good_since: Option<Instant>,
    changed_at: Option<Instant>,
    raised_at: Option<Instant>,
    /// Doubles each time a raise brought the trouble back.
    patience: Duration,
}

impl Default for UplinkGovernor {
    fn default() -> Self {
        Self {
            level: UplinkLevel::Full,
            round_trips: VecDeque::new(),
            bad_since: None,
            good_since: None,
            changed_at: None,
            raised_at: None,
            patience: GOOD_BEFORE_RAISE,
        }
    }
}

impl UplinkGovernor {
    /// Returns the new level when it changes.
    pub fn observe(
        &mut self,
        now: Instant,
        sample: UplinkSample,
        sending_video: bool,
    ) -> Option<UplinkLevel> {
        let round_trip = sample.round_trip_ms?;
        while self
            .round_trips
            .front()
            .is_some_and(|(at, _)| now.duration_since(*at) > BASELINE_WINDOW)
        {
            self.round_trips.pop_front();
        }
        self.round_trips.push_back((now, round_trip));
        let baseline = self
            .round_trips
            .iter()
            .map(|(_, value)| *value)
            .fold(f64::INFINITY, f64::min);

        if round_trip - baseline >= QUEUE_MS || sample.loss >= HEAVY_LOSS {
            self.good_since = None;
            let since = *self.bad_since.get_or_insert(now);
            let settled = self
                .changed_at
                .is_none_or(|at| now.duration_since(at) >= SETTLE);
            if now.duration_since(since) < BAD_BEFORE_STEP || !settled {
                return None;
            }
            let next = match self.level {
                UplinkLevel::Full if sending_video => UplinkLevel::SpareVideo,
                UplinkLevel::Full | UplinkLevel::SpareVideo => UplinkLevel::SpareVoice,
                UplinkLevel::SpareVoice => return None,
            };
            if self
                .raised_at
                .take()
                .is_some_and(|at| now.duration_since(at) <= RELAPSE)
            {
                self.patience = (self.patience * 2).min(GOOD_BEFORE_RAISE_MAX);
            }
            return Some(self.change(now, next));
        }

        self.bad_since = None;
        let since = *self.good_since.get_or_insert(now);
        if self.level == UplinkLevel::Full || now.duration_since(since) < self.patience {
            return None;
        }
        self.raised_at = Some(now);
        let next = match self.level {
            UplinkLevel::SpareVoice if sending_video => UplinkLevel::SpareVideo,
            _ => UplinkLevel::Full,
        };
        Some(self.change(now, next))
    }

    fn change(&mut self, now: Instant, level: UplinkLevel) -> UplinkLevel {
        self.level = level;
        self.changed_at = Some(now);
        self.bad_since = None;
        self.good_since = None;
        level
    }
}

/// A receiver reports about every 5 s at most. A report older than this belongs to a track
/// that was replaced: its last figures stay in the statistics for good.
const REPORT_LIFETIME: Duration = Duration::from_secs(12);

/// Tells reports that still come in from the ones left behind.
#[derive(Debug, Default)]
struct FreshReports {
    seen: HashMap<String, (u64, Instant)>,
}

impl FreshReports {
    /// `count` grows with every report about the stream `id`.
    fn is_fresh(&mut self, id: &str, count: u64, now: Instant) -> bool {
        match self.seen.get_mut(id) {
            Some((last, at)) => {
                if *last != count {
                    (*last, *at) = (count, now);
                }
                now.duration_since(*at) <= REPORT_LIFETIME
            }
            None => {
                self.seen.insert(id.to_owned(), (count, now));
                true
            }
        }
    }
}

/// One look at the connection.
struct Look {
    /// Everything received so far, in no particular unit.
    received: u64,
    /// How often the server showed that it got something from us.
    answers: u64,
    uplink: UplinkSample,
}

async fn look(room: &Room, reports: &mut FreshReports) -> Option<Look> {
    let stats = tokio::time::timeout(SAMPLE_TIMEOUT, room.get_stats())
        .await
        .ok()?
        .ok()?;
    let (mut received, mut answers) = (0_u64, 0_u64);
    let mut uplink = UplinkSample::default();
    let now = Instant::now();
    for stat in stats.publisher_stats.iter().chain(&stats.subscriber_stats) {
        match stat {
            RtcStats::Transport(transport) => received += transport.transport.bytes_received,
            RtcStats::CandidatePair(pair) => {
                received += pair.candidate_pair.bytes_received
                    + pair.candidate_pair.responses_received
                    + pair.candidate_pair.requests_received;
                answers += pair.candidate_pair.responses_received;
            }
            RtcStats::RemoteInboundRtp(remote) => {
                let report = &remote.remote_inbound;
                let count = report.round_trip_time_measurements;
                answers += count;
                if !reports.is_fresh(&remote.rtc.id, count, now) {
                    continue;
                }
                if report.round_trip_time_measurements > 0 {
                    let round_trip = report.round_trip_time * 1_000.0;
                    uplink.round_trip_ms =
                        Some(uplink.round_trip_ms.unwrap_or(0.0).max(round_trip));
                }
                uplink.loss = uplink.loss.max(report.fraction_lost);
            }
            _ => {}
        }
    }
    Some(Look {
        received,
        answers,
        uplink,
    })
}

/// Runs beside a connected room until it is dropped.
pub(crate) async fn watch(
    app: AppHandle,
    shared: crate::audio::state::SharedAudioEngineState,
    room: Arc<Room>,
) {
    let mut stall = LinkStall::default();
    let mut governor = UplinkGovernor::default();
    let mut reports = FreshReports::default();
    let mut ticker = tokio::time::interval(SAMPLE_INTERVAL);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ticker.tick().await;
        if room.connection_state() != ConnectionState::Connected {
            // LiveKit knows by itself now, and reports the way back.
            stall = LinkStall::default();
            continue;
        }
        let Some(seen) = look(&room, &mut reports).await else {
            continue;
        };
        let now = Instant::now();
        if let Some(stalled) = stall.observe(now, seen.received, seen.answers) {
            crate::audio::engine::report_stall(&app, &shared, stalled);
        }
        let sending_video = crate::video::state::is_sending_video(&app);
        if let Some(level) = governor.observe(now, seen.uplink, sending_video) {
            // Not awaited here: a publish on a bad link takes a while, and a stall meanwhile
            // must still be seen.
            tokio::spawn(crate::audio::state::apply_uplink_level(
                app.clone(),
                Arc::clone(&shared),
                Arc::clone(&room),
                level,
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seconds(value: u64) -> Duration {
        Duration::from_secs(value)
    }

    #[test]
    fn silence_after_steady_traffic_is_a_stall_within_seconds() {
        let start = Instant::now();
        let mut stall = StallDetector::new(STALL_AFTER_FLOW, STALL_WHEN_QUIET);
        for second in 0..10 {
            assert_eq!(stall.observe(start + seconds(second), second), None);
        }
        assert_eq!(stall.observe(start + seconds(10), 9), None);
        assert_eq!(stall.observe(start + seconds(11), 9), None);
        assert_eq!(stall.observe(start + seconds(12), 9), Some(true));
        assert_eq!(stall.observe(start + seconds(13), 9), None, "said once");
        assert_eq!(stall.observe(start + seconds(14), 10), Some(false));
    }

    #[test]
    fn a_quiet_room_is_not_a_stall() {
        // Only ICE checks: something every third second.
        let start = Instant::now();
        let mut stall = StallDetector::new(STALL_AFTER_FLOW, STALL_WHEN_QUIET);
        for second in 0..60 {
            assert_eq!(stall.observe(start + seconds(second), second / 3), None);
        }
    }

    #[test]
    fn hearing_others_does_not_hide_that_nobody_hears_you() {
        let start = Instant::now();
        let mut stall = LinkStall::default();
        for second in 0..20 {
            let changed = stall.observe(start + seconds(second), second, second / 3);
            assert_eq!(changed, None);
        }
        let changes: Vec<_> = (20..40)
            .filter_map(|second| {
                let changed = stall.observe(start + seconds(second), second, 6)?;
                Some((second, changed))
            })
            .collect();
        assert_eq!(changes, [(26, true)]);
        assert_eq!(stall.observe(start + seconds(40), 40, 7), Some(false));
    }

    #[test]
    fn a_replaced_track_stops_counting() {
        let start = Instant::now();
        let mut reports = FreshReports::default();
        for second in 0..60 {
            let now = start + seconds(second);
            assert!(reports.is_fresh("live", second / 5, now));
            assert_eq!(reports.is_fresh("replaced", 3, now), second <= 12);
        }
    }

    fn feed(
        governor: &mut UplinkGovernor,
        start: Instant,
        range: std::ops::Range<u64>,
        round_trip: f64,
        video: bool,
    ) -> Vec<(u64, UplinkLevel)> {
        range
            .filter_map(|second| {
                let sample = UplinkSample {
                    round_trip_ms: Some(round_trip),
                    loss: 0.0,
                };
                governor
                    .observe(start + seconds(second), sample, video)
                    .map(|level| (second, level))
            })
            .collect()
    }

    #[test]
    fn the_picture_gives_way_before_the_voice() {
        let start = Instant::now();
        let mut governor = UplinkGovernor::default();
        assert!(feed(&mut governor, start, 0..10, 40.0, true).is_empty());
        let steps = feed(&mut governor, start, 10..40, 700.0, true);
        assert_eq!(
            steps,
            [(13, UplinkLevel::SpareVideo), (19, UplinkLevel::SpareVoice)]
        );
    }

    #[test]
    fn without_a_picture_the_voice_gives_way() {
        let start = Instant::now();
        let mut governor = UplinkGovernor::default();
        feed(&mut governor, start, 0..10, 40.0, false);
        let steps = feed(&mut governor, start, 10..20, 700.0, false);
        assert_eq!(steps, [(13, UplinkLevel::SpareVoice)]);
    }

    #[test]
    fn a_far_away_server_is_not_congestion() {
        let start = Instant::now();
        let mut governor = UplinkGovernor::default();
        assert!(feed(&mut governor, start, 0..300, 900.0, true).is_empty());
    }

    #[test]
    fn quality_returns_and_waits_longer_after_a_relapse() {
        let start = Instant::now();
        let mut governor = UplinkGovernor::default();
        feed(&mut governor, start, 0..10, 40.0, false);
        feed(&mut governor, start, 10..14, 700.0, false);
        let raised = feed(&mut governor, start, 14..90, 40.0, false);
        assert_eq!(raised, [(74, UplinkLevel::Full)]);
        let relapse = feed(&mut governor, start, 90..100, 700.0, false);
        assert_eq!(relapse, [(93, UplinkLevel::SpareVoice)]);
        let raised = feed(&mut governor, start, 100..300, 40.0, false);
        assert_eq!(raised, [(220, UplinkLevel::Full)]);
    }

    #[test]
    fn heavy_loss_without_a_queue_counts_too() {
        let start = Instant::now();
        let mut governor = UplinkGovernor::default();
        let level = (0..5).find_map(|second| {
            let sample = UplinkSample {
                round_trip_ms: Some(40.0),
                loss: 0.3,
            };
            governor.observe(start + seconds(second), sample, false)
        });
        assert_eq!(level, Some(UplinkLevel::SpareVoice));
    }
}
