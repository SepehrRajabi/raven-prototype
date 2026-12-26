//! Settings › System check: what Raven uses from this system, and whether it is there.
//!
//! Facts only; the words and the install commands are in `lib/systemCheck.ts`. Runs when
//! the page is opened or asks again, never by itself.

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub enum Part {
    WebView,
    Display,
    Drawing,
    Video,
    ScreenShare,
    SystemAudio,
    Sound,
    PasswordStore,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckedPart {
    pub part: Part,
    pub works: bool,
    /// What is in use, such as a version.
    pub value: String,
    /// What is missing, by the names `systemCheck.ts` has packages for.
    pub missing: Vec<String>,
    /// What the system said, word for word.
    pub detail: String,
}

impl CheckedPart {
    fn works(part: Part, value: impl Into<String>) -> Self {
        Self { part, works: true, value: value.into(), missing: Vec::new(), detail: String::new() }
    }

    fn fails(part: Part, missing: &[&str], detail: impl Into<String>) -> Self {
        Self {
            part,
            works: false,
            value: String::new(),
            missing: missing.iter().map(|name| name.to_string()).collect(),
            detail: detail.into(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemCheck {
    pub parts: Vec<CheckedPart>,
    /// `ID` and `ID_LIKE` of /etc/os-release; empty away from Linux.
    pub distro: Vec<String>,
    /// The desktops named in XDG_CURRENT_DESKTOP, in lower case; empty away from Linux.
    pub desktop: Vec<String>,
    /// Raven draws without the graphics card; `None` where that is not a choice.
    pub software_drawing: Option<bool>,
    /// Raven runs in a Flatpak, which brings GStreamer and PipeWire's tools with it.
    pub flatpak: bool,
}

#[tauri::command]
pub async fn system_check() -> Result<SystemCheck, String> {
    // The display is asked on GTK's thread; everything else can take seconds and must not be.
    #[cfg(target_os = "linux")]
    let display = {
        let (send, receive) = tokio::sync::oneshot::channel();
        gtk::glib::idle_add_once(move || {
            let _ = send.send(display_name());
        });
        receive.await.unwrap_or_default()
    };
    #[cfg(not(target_os = "linux"))]
    let display = String::new();
    tauri::async_runtime::spawn_blocking(move || run(display))
        .await
        .map_err(|err| format!("The check stopped: {err}"))
}

/// Takes effect when Raven starts next.
#[tauri::command]
pub fn system_set_software_drawing(on: bool) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    return crate::startup::linux::set_software_drawing(on).map_err(|err| err.to_string());
    #[cfg(not(target_os = "linux"))]
    {
        let _ = on;
        Err("Only Raven for Linux has software drawing.".to_string())
    }
}

fn run(display: String) -> SystemCheck {
    let web_view = CheckedPart::works(Part::WebView, crate::startup::web_view_name());
    // Each of these waits for another program; side by side they take as long as one.
    let (sound, passwords) = std::thread::scope(|scope| {
        let sound = scope.spawn(sound);
        let passwords = scope.spawn(password_store);
        (sound.join(), passwords.join())
    });
    let mut parts = vec![web_view];
    #[cfg(target_os = "linux")]
    parts.extend(linux_parts(display));
    #[cfg(not(target_os = "linux"))]
    let _ = display;
    parts.extend(sound);
    parts.extend(passwords);

    #[cfg(target_os = "linux")]
    let (distro, desktop, software_drawing) = (
        crate::video_playback::distro_ids(&os_release()),
        std::env::var("XDG_CURRENT_DESKTOP")
            .unwrap_or_default()
            .split(':')
            .filter(|name| !name.is_empty())
            .map(str::to_lowercase)
            .collect(),
        Some(crate::startup::linux::software_drawing()),
    );
    #[cfg(not(target_os = "linux"))]
    let (distro, desktop, software_drawing) = (Vec::new(), Vec::new(), None);
    SystemCheck { parts, distro, desktop, software_drawing, flatpak: crate::sandbox::in_flatpak() }
}

/// The system's own os-release. Inside a Flatpak /etc/os-release names the runtime, and
/// Flatpak shows the host's at /run/host/os-release.
#[cfg(target_os = "linux")]
fn os_release() -> String {
    let host = crate::sandbox::in_flatpak().then(|| std::fs::read_to_string("/run/host/os-release").ok()).flatten();
    host.or_else(|| std::fs::read_to_string("/etc/os-release").ok()).unwrap_or_default()
}

fn sound() -> CheckedPart {
    let (inputs, outputs) = (crate::audio::capture::list_input_devices().len(), crate::audio::capture::list_output_devices().len());
    let count = |count: usize, one: &str, many: &str| format!("{count} {}", if count == 1 { one } else { many });
    match (inputs, outputs) {
        (0, 0) => CheckedPart::fails(Part::Sound, &["microphone", "speaker"], ""),
        (0, _) => CheckedPart::fails(Part::Sound, &["microphone"], ""),
        (_, 0) => CheckedPart::fails(Part::Sound, &["speaker"], ""),
        _ => CheckedPart::works(Part::Sound, format!("{}, {}", count(inputs, "input", "inputs"), count(outputs, "output", "outputs"))),
    }
}

fn password_store() -> CheckedPart {
    match crate::secrets::store_answers() {
        Ok(()) => CheckedPart::works(Part::PasswordStore, ""),
        Err(detail) => CheckedPart::fails(Part::PasswordStore, &["passwordStore"], detail),
    }
}

/// "X11", "XWayland" or "Wayland".
#[cfg(target_os = "linux")]
fn display_name() -> String {
    use gtk::prelude::*;
    let backend = gtk::gdk::Display::default().map(|display| display.type_().name().to_string()).unwrap_or_default();
    if backend.contains("Wayland") {
        "Wayland".into()
    } else if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        "XWayland".into()
    } else {
        "X11".into()
    }
}

/// A check that broke must not read as a part that works.
#[cfg(target_os = "linux")]
const CHECK_STOPPED: &str = "Raven’s own check of this part stopped unexpectedly.";

#[cfg(target_os = "linux")]
fn linux_parts(display: String) -> Vec<CheckedPart> {
    use crate::audio::capture::{platform::linux::system_tool, system_audio_runtime_readiness};

    let has_tool = |name: &str| system_tool(name).is_absolute();
    let (video, portal, plugin, system_audio) = std::thread::scope(|scope| {
        let video = scope.spawn(crate::video_playback::check);
        let portal = scope.spawn(crate::video::capture::screen_portal_readiness);
        let plugin = scope.spawn(crate::video::capture::pipewire_plugin_installed);
        let system_audio = scope.spawn(system_audio_runtime_readiness);
        (video.join(), portal.join(), plugin.join(), system_audio.join())
    });

    let mut parts = vec![
        CheckedPart::works(Part::Display, display),
        CheckedPart::works(Part::Drawing, ""),
    ];
    parts.push(match video {
        Ok(video) => CheckedPart {
            part: Part::Video,
            works: video.ready,
            value: String::new(),
            missing: video.missing,
            detail: video.detail,
        },
        Err(_) => CheckedPart::fails(Part::Video, &[], CHECK_STOPPED),
    });
    let mut missing = Vec::new();
    let mut detail = String::new();
    if let Err(error) = portal.unwrap_or_else(|_| Err(CHECK_STOPPED.into())) {
        missing.push("portal");
        detail = error;
    }
    if !has_tool("gst-launch-1.0") {
        missing.push("gstLaunch");
    }
    if !plugin.unwrap_or(false) {
        missing.push("pipewiresrc");
    }
    parts.push(if missing.is_empty() {
        CheckedPart::works(Part::ScreenShare, "")
    } else {
        CheckedPart::fails(Part::ScreenShare, &missing, detail)
    });
    parts.push(match system_audio.unwrap_or_else(|_| Err(CHECK_STOPPED.into())) {
        Err(error) => {
            let missing: Vec<&str> = [("pw-record", "pwRecord"), ("pw-dump", "pwDump")]
                .into_iter()
                .filter(|(tool, _)| !has_tool(tool))
                .map(|(_, name)| name)
                .collect();
            CheckedPart::fails(Part::SystemAudio, &missing, error)
        }
        Ok(()) => CheckedPart::works(Part::SystemAudio, ""),
    });
    parts
}
