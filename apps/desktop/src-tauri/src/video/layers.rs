//! Asks LiveKit for no more video than is on screen.
//!
//! A camera is sent in several sizes. Without a hint LiveKit forwards the largest, so a face
//! drawn 200 px wide cost a 720p download and decode. Every picture in the interface reports
//! the box it is drawn in to the [`VideoFrameHub`]; this follows those reports. A picture
//! nobody can see (its view is closed, its window minimised or hidden) is paused at the
//! server and starts again when it is seen. This stays between the viewer and the server:
//! nobody else in the call can tell.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use livekit::prelude::{Room, TrackKind};
use livekit::track::TrackDimension;
use livekit::ConnectionState;
use tauri::{AppHandle, Manager};

use crate::video::domain::{VideoPresentationSettings, VideoTrackSource};
use crate::video::engine::{remote_stream_id, video_track_source};
use crate::video::stream::{VideoFrameHub, ViewBox};

const FOLLOW_INTERVAL: Duration = Duration::from_millis(300);
/// A picture that moves between views is briefly in none of them.
const UNSEEN_GRACE: Duration = Duration::from_millis(1500);
/// Sizes asked for, as a share of the published one. In steps, so a view that grows smoothly
/// does not send a request a frame. LiveKit's own layers sit at a quarter and a half.
const STEPS: [f64; 6] = [1.0 / 6.0, 0.25, 1.0 / 3.0, 0.5, 0.75, 1.0];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Request {
    Paused,
    Size(u32, u32),
}

#[derive(Debug)]
struct Layer {
    /// As the sender announced it. The SDK overwrites its own copy with what we ask for.
    published: (u32, u32),
    sent: Option<Request>,
    unseen_since: Option<Instant>,
}

/// What was asked for each remote stream.
#[derive(Clone, Debug, Default)]
pub struct LayerBook(Arc<Mutex<HashMap<String, Layer>>>);

impl LayerBook {
    /// The size the sender publishes.
    pub fn published(&self, stream_id: &str) -> Option<(u32, u32)> {
        self.0
            .lock()
            .ok()?
            .get(stream_id)
            .map(|layer| layer.published)
    }

    /// A track was subscribed (again), which LiveKit starts at full size.
    pub fn restarted(&self, stream_id: &str) {
        if let Ok(mut layers) = self.0.lock() {
            if let Some(layer) = layers.get_mut(stream_id) {
                layer.sent = None;
                layer.unseen_since = None;
            }
        }
    }

    /// A full reconnect forgets every request.
    pub fn reconnected(&self) {
        if let Ok(mut layers) = self.0.lock() {
            for layer in layers.values_mut() {
                layer.sent = None;
            }
        }
    }
}

/// The size to ask for so a `published` picture is sharp in `views`, within `limit`.
fn wanted_size(published: (u32, u32), views: &[ViewBox], limit: (u32, u32)) -> (u32, u32) {
    let (width, height) = (f64::from(published.0.max(1)), f64::from(published.1.max(1)));
    let shown = views
        .iter()
        .map(|view| match view {
            ViewBox::Unknown => 1.0,
            ViewBox::Sized {
                width: box_width,
                height: box_height,
                cover,
            } => {
                let (x, y) = (
                    f64::from(*box_width) / width,
                    f64::from(*box_height) / height,
                );
                if *cover {
                    x.max(y)
                } else {
                    x.min(y)
                }
            }
        })
        .fold(0.0, f64::max);
    // Frames are cut to the presentation limit anyway.
    let allowed = (f64::from(limit.0) / width).min(f64::from(limit.1) / height);
    let scale = shown.min(allowed).min(1.0);
    let step = STEPS
        .into_iter()
        .find(|step| *step >= scale - 1e-3)
        .unwrap_or(1.0);
    ((width * step).ceil() as u32, (height * step).ceil() as u32)
}

/// Runs beside the viewer's room until it is dropped.
pub(crate) async fn follow_views(
    app: AppHandle,
    room: Arc<Room>,
    book: LayerBook,
    hub: VideoFrameHub,
    presentation: Arc<RwLock<VideoPresentationSettings>>,
) {
    let mut ticker = tokio::time::interval(FOLLOW_INTERVAL);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ticker.tick().await;
        hub.set_hidden_windows(|label| window_hidden(&app, label));
        if room.connection_state() != ConnectionState::Connected {
            continue;
        }
        follow_once(&room, &book, &hub, &presentation, Instant::now());
    }
}

fn window_hidden(app: &AppHandle, label: &str) -> bool {
    app.get_webview_window(label).is_some_and(|window| {
        window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(true)
    })
}

fn follow_once(
    room: &Room,
    book: &LayerBook,
    hub: &VideoFrameHub,
    presentation: &RwLock<VideoPresentationSettings>,
    now: Instant,
) {
    let Ok(mut layers) = book.0.lock() else {
        return;
    };
    let mut live = Vec::new();
    for participant in room.remote_participants().into_values() {
        for publication in participant.track_publications().into_values() {
            let Some(source) = video_track_source(publication.source()) else {
                continue;
            };
            if publication.kind() != TrackKind::Video || !publication.is_subscribed() {
                continue;
            }
            let stream_id = remote_stream_id(&publication.sid().to_string());
            live.push(stream_id.clone());
            let views = hub.views(&stream_id);
            let layer = layers.entry(stream_id).or_insert_with(|| {
                let TrackDimension(width, height) = publication.dimension();
                Layer {
                    published: (width, height),
                    sent: None,
                    unseen_since: None,
                }
            });
            let request = if views.is_empty() {
                let since = *layer.unseen_since.get_or_insert(now);
                if now.duration_since(since) < UNSEEN_GRACE {
                    continue;
                }
                Request::Paused
            } else {
                layer.unseen_since = None;
                let limit = presentation
                    .read()
                    .map(|settings| {
                        let (width, height, _, _) = settings.limits_for(source);
                        (width, height)
                    })
                    .unwrap_or(layer.published);
                let (width, height) = if source == VideoTrackSource::Camera {
                    wanted_size(layer.published, &views, limit)
                } else {
                    // A share is sent in one size.
                    layer.published
                };
                Request::Size(width, height)
            };
            if layer.sent == Some(request) {
                continue;
            }
            match request {
                Request::Paused => publication.set_enabled(false),
                Request::Size(width, height) => {
                    // Resuming sends the size it holds, so the size always follows.
                    publication.set_enabled(true);
                    publication.update_video_dimensions(TrackDimension(width, height));
                }
            }
            layer.sent = Some(request);
        }
    }
    // Unsubscribed tracks keep their published size: subscribing again starts from it.
    for (stream_id, layer) in layers.iter_mut() {
        if !live.contains(stream_id) {
            layer.sent = None;
            layer.unseen_since = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HD: (u32, u32) = (1280, 720);
    const LIMIT: (u32, u32) = (960, 540);

    fn face(side: u32) -> ViewBox {
        ViewBox::Sized {
            width: side,
            height: side,
            cover: true,
        }
    }

    #[test]
    fn a_face_asks_for_the_layer_that_covers_it() {
        assert_eq!(wanted_size(HD, &[face(120)], LIMIT), (214, 120));
        assert_eq!(wanted_size(HD, &[face(170)], LIMIT), (320, 180));
        assert_eq!(wanted_size(HD, &[face(208)], LIMIT), (427, 240));
        assert_eq!(wanted_size(HD, &[face(416)], LIMIT), (960, 540));
    }

    #[test]
    fn the_largest_view_decides_and_the_limit_caps_it() {
        assert_eq!(wanted_size(HD, &[face(100), face(300)], LIMIT), (640, 360));
        assert_eq!(wanted_size(HD, &[face(2000)], LIMIT), (960, 540));
        assert_eq!(wanted_size(HD, &[ViewBox::Unknown], LIMIT), (960, 540));
    }

    #[test]
    fn a_contained_picture_needs_only_the_side_that_fits() {
        let wide = ViewBox::Sized {
            width: 1280,
            height: 180,
            cover: false,
        };
        assert_eq!(wanted_size(HD, &[wide], LIMIT), (320, 180));
    }

    #[test]
    fn a_small_camera_is_never_asked_to_grow() {
        assert_eq!(wanted_size((320, 180), &[face(900)], LIMIT), (320, 180));
    }
}
