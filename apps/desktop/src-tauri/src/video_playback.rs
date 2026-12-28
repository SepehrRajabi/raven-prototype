//! Whether the webview can play a WebM (GIFs and video stickers), and if not, exactly why.
//!
//! Only Linux needs asking. WebKitGTK plays video through GStreamer, and where a plugin it
//! needs is missing, giving a `<video>` a source freezes the page instead of failing. The
//! interface asks here first, shows the still picture when the answer is no, and tells the
//! person which part is missing.
//!
//! The check runs in this process with the same GStreamer and environment WebKit gets, so
//! it sees what WebKit would see and not only what is installed.

use serde::Serialize;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoPlayback {
    /// Everything GStreamer needs is there. Always true away from Linux, where the webview's
    /// own `canPlayType` is the whole answer.
    pub ready: bool,
    pub cause: Option<PlaybackCause>,
    /// GStreamer elements that were not found, by the names `gst-inspect-1.0` uses.
    pub missing: Vec<String>,
    /// What the loader said, when the system's GStreamer does not load in the AppImage.
    pub detail: String,
    /// `ID` and `ID_LIKE` of the system's os-release, most specific first.
    pub distro: Vec<String>,
    /// Raven runs from its Flatpak, whose runtime brings GStreamer: installing the system's
    /// plugins changes nothing.
    pub flatpak: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub enum PlaybackCause {
    /// There is no GStreamer on the system for the AppImage to use.
    NotInstalled,
    /// There is one, but it does not load beside the AppImage's libraries.
    Incompatible,
    /// `RAVEN_GSTREAMER=bundled` was set, which keeps to the AppImage's core without plugins.
    TurnedOff,
    /// GStreamer is there, without some of the plugins.
    MissingPlugins,
}

#[cfg(target_os = "linux")]
impl PlaybackCause {
    fn in_words(self) -> &'static str {
        match self {
            Self::NotInstalled => "GStreamer is not installed",
            Self::Incompatible => "the system's GStreamer does not load with the AppImage's libraries",
            Self::TurnedOff => "RAVEN_GSTREAMER=bundled is set",
            Self::MissingPlugins => "GStreamer is installed without some plugins",
        }
    }
}

#[tauri::command]
pub async fn video_playback_check() -> VideoPlayback {
    // The first scan of the plugin folders can take seconds.
    tauri::async_runtime::spawn_blocking(check).await.unwrap_or_default()
}

#[cfg(not(target_os = "linux"))]
fn check() -> VideoPlayback {
    VideoPlayback { ready: true, ..Default::default() }
}

#[cfg(target_os = "linux")]
pub(crate) fn check() -> VideoPlayback {
    static RESULT: std::sync::OnceLock<VideoPlayback> = std::sync::OnceLock::new();
    RESULT
        .get_or_init(|| {
            let mut result = diagnose(
                std::env::var("RAVEN_GSTREAMER").ok().as_deref(),
                &std::env::var("RAVEN_GSTREAMER_PROBLEM").unwrap_or_default(),
                gstreamer::missing_elements(),
                &crate::sandbox::host_os_release(),
            );
            result.flatpak = crate::sandbox::in_flatpak();
            if let Some(cause) = result.cause {
                eprintln!(
                    "[raven] GIFs and video stickers stay still: {}. Missing GStreamer elements: {}. See docs/linux.md. {}",
                    cause.in_words(),
                    if result.missing.is_empty() { "not checked".to_string() } else { result.missing.join(", ") },
                    result.detail
                );
            }
            result
        })
        .clone()
}

/// What the parts found amount to. `appimage` is what the AppImage's launcher chose
/// (infra/release/linux/raven-gstreamer.sh); it is unset for packages.
#[cfg(any(target_os = "linux", test))]
fn diagnose(appimage: Option<&str>, problem: &str, missing: Option<Vec<String>>, os_release: &str) -> VideoPlayback {
    let distro = distro_ids(os_release);
    let (loaded, missing) = match missing {
        Some(missing) => (true, missing),
        None => (false, Vec::new()),
    };
    if loaded && missing.is_empty() {
        return VideoPlayback { ready: true, distro, ..Default::default() };
    }
    let cause = match appimage {
        Some("missing") => PlaybackCause::NotInstalled,
        Some("incompatible") => PlaybackCause::Incompatible,
        Some("bundled") => PlaybackCause::TurnedOff,
        _ if !loaded => PlaybackCause::NotInstalled,
        _ => PlaybackCause::MissingPlugins,
    };
    VideoPlayback { ready: false, cause: Some(cause), missing, detail: problem.trim().to_string(), distro, ..Default::default() }
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn distro_ids(os_release: &str) -> Vec<String> {
    let value = |key: &str| {
        os_release
            .lines()
            .find_map(|line| line.strip_prefix(key)?.strip_prefix('='))
            .map(|value| value.trim().trim_matches(['"', '\'']).to_lowercase())
            .unwrap_or_default()
    };
    [value("ID"), value("ID_LIKE")]
        .iter()
        .flat_map(|ids| ids.split_whitespace())
        .map(str::to_string)
        .collect()
}

#[cfg(target_os = "linux")]
mod gstreamer {
    use std::ffi::{c_char, c_int, c_void, CStr, CString};

    /// What playing a WebM without sound takes. Any one name of a row will do; the first is
    /// the one reported. WebKit creates `autoaudiosink` even for a muted video.
    const NEEDED: &[&[&str]] = &[
        &["playbin3", "playbin"],
        &["appsink"],
        &["videoconvert"],
        &["audioconvert"],
        &["matroskademux"],
        &["vp9dec", "avdec_vp9", "vavp9dec", "vaapivp9dec", "nvvp9dec", "v4l2slvp9dec"],
        &["autoaudiosink"],
    ];

    type InitCheck = unsafe extern "C" fn(*mut c_int, *mut *mut *mut c_char, *mut *mut c_void) -> c_int;
    type FactoryFind = unsafe extern "C" fn(*const c_char) -> *mut c_void;
    type ObjectUnref = unsafe extern "C" fn(*mut c_void);

    /// The needed elements this GStreamer does not have, or `None` when there is no usable
    /// GStreamer. Looked up at runtime: Raven itself does not link to it, WebKit does.
    pub fn missing_elements() -> Option<Vec<String>> {
        // SAFETY: the library is opened by its stable name and never closed, and the three
        // functions are called with the signatures of GStreamer 1.0's stable C API.
        // `gst_init_check` accepts null for all three arguments and may be called repeatedly.
        unsafe {
            let library = libc::dlopen(c"libgstreamer-1.0.so.0".as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
            if library.is_null() {
                return None;
            }
            let symbol = |name: &CStr| {
                let found = libc::dlsym(library, name.as_ptr());
                (!found.is_null()).then_some(found)
            };
            let init: InitCheck = std::mem::transmute(symbol(c"gst_init_check")?);
            let find: FactoryFind = std::mem::transmute(symbol(c"gst_element_factory_find")?);
            let unref: ObjectUnref = std::mem::transmute(symbol(c"gst_object_unref")?);
            if init(std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()) == 0 {
                return None;
            }
            let has = |name: &str| {
                let Ok(name) = CString::new(name) else { return false };
                let factory = find(name.as_ptr());
                if factory.is_null() {
                    return false;
                }
                unref(factory);
                true
            };
            Some(
                NEEDED
                    .iter()
                    .filter(|names| !names.iter().any(|name| has(name)))
                    .map(|names| names[0].to_string())
                    .collect(),
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ARCH: &str = "NAME=\"Arch Linux\"\nID=arch\n";

    #[test]
    fn everything_there_is_ready_whatever_the_launcher_chose() {
        for appimage in [None, Some("system"), Some("bundled")] {
            let result = diagnose(appimage, "", Some(vec![]), ARCH);
            assert!(result.ready);
            assert_eq!(result.cause, None);
        }
    }

    #[test]
    fn the_cause_is_the_launchers_when_it_did_not_use_the_system() {
        let missing = || Some(vec!["vp9dec".to_string()]);
        let cause = |appimage, missing| diagnose(appimage, "", missing, ARCH).cause;
        assert_eq!(cause(Some("missing"), missing()), Some(PlaybackCause::NotInstalled));
        assert_eq!(cause(Some("incompatible"), missing()), Some(PlaybackCause::Incompatible));
        assert_eq!(cause(Some("bundled"), missing()), Some(PlaybackCause::TurnedOff));
        assert_eq!(cause(Some("system"), missing()), Some(PlaybackCause::MissingPlugins));
        assert_eq!(cause(None, missing()), Some(PlaybackCause::MissingPlugins));
        assert_eq!(cause(None, None), Some(PlaybackCause::NotInstalled));
    }

    #[test]
    fn distro_ids_list_the_distribution_before_what_it_is_like() {
        assert_eq!(distro_ids(ARCH), ["arch"]);
        assert_eq!(distro_ids("ID=\"linuxmint\"\nID_LIKE=\"ubuntu debian\"\nVERSION_ID=\"22\"\n"), ["linuxmint", "ubuntu", "debian"]);
        assert!(distro_ids("").is_empty());
    }

    #[test]
    fn serializes_as_the_interface_reads_it() {
        let json = serde_json::to_value(diagnose(Some("missing"), "", Some(vec!["vp9dec".into()]), ARCH)).unwrap();
        assert_eq!(json["cause"], "notInstalled");
        assert_eq!(json["missing"][0], "vp9dec");
        assert_eq!(json["ready"], false);
        assert_eq!(json["flatpak"], false);
    }
}
