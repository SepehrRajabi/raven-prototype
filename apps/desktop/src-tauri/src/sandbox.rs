//! Whether Raven runs inside a Flatpak. The sandbox changes a few things Raven does on Linux:
//! Flatpak updates it, and it can't see other programs (see "Flatpak" in docs/linux.md).

/// Flatpak puts this file at the root of every sandbox it starts.
pub fn in_flatpak() -> bool {
    cfg!(target_os = "linux") && std::path::Path::new("/.flatpak-info").is_file()
}

/// The system's own os-release. Inside a Flatpak /etc/os-release names the runtime, and
/// Flatpak shows the host's at /run/host/os-release.
#[cfg(target_os = "linux")]
pub fn host_os_release() -> String {
    let host = in_flatpak().then(|| std::fs::read_to_string("/run/host/os-release").ok()).flatten();
    host.or_else(|| std::fs::read_to_string("/etc/os-release").ok()).unwrap_or_default()
}
