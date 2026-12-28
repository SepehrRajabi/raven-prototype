//! Whether Raven runs inside a Flatpak. The sandbox changes a few things Raven does on Linux:
//! Flatpak updates it, and it can't see other programs (see "Flatpak" in docs/linux.md).

/// Flatpak puts this file at the root of every sandbox it starts.
pub fn in_flatpak() -> bool {
    cfg!(target_os = "linux") && std::path::Path::new("/.flatpak-info").is_file()
}
