//! The apps that are open on this computer, for the activity a person may choose to share.
//!
//! The page asks only while the person has activity sharing on, or while they are picking
//! apps to add. It matches the list against the apps they added and sends the server the
//! name of one of those, or nothing. The list itself never leaves the device. Only app
//! names and identifiers are read: never window titles, documents or anything inside an
//! app.

#[derive(serde::Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RunningApp {
    /// Stable across launches: the bundle identifier on macOS, the program's file name
    /// elsewhere.
    id: String,
    /// What the system calls it.
    name: String,
}

/// Sorted by name, one entry per app, Raven left out.
#[tauri::command]
pub async fn activity_running_apps() -> Result<Vec<RunningApp>, String> {
    tauri::async_runtime::spawn_blocking(|| tidy(platform::running_apps()))
        .await
        .map_err(|err| format!("Couldn't list open apps: {err}"))?
}

fn tidy(apps: Result<Vec<RunningApp>, String>) -> Result<Vec<RunningApp>, String> {
    let mut apps: Vec<RunningApp> = apps?
        .into_iter()
        .filter_map(|app| {
            let id = app.id.trim().to_string();
            let name = app.name.trim().chars().take(64).collect::<String>();
            (!id.is_empty() && !name.is_empty() && !is_raven(&id)).then_some(RunningApp { id, name })
        })
        .collect();
    apps.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then(a.id.cmp(&b.id)));
    apps.dedup_by(|a, b| a.id == b.id);
    Ok(apps)
}

fn is_raven(id: &str) -> bool {
    let id = id.to_ascii_lowercase();
    id == "app.raven.desktop" || id == "raven-desktop" || id == "raven-desktop.exe" || id == "raven.exe"
}

#[cfg(target_os = "macos")]
mod platform {
    use super::RunningApp;
    use objc2_app_kit::{NSApplicationActivationPolicy, NSWorkspace};

    /// Apps with a Dock icon. NSWorkspace needs no permission and is safe off the main
    /// thread.
    pub fn running_apps() -> Result<Vec<RunningApp>, String> {
        let apps = NSWorkspace::sharedWorkspace().runningApplications();
        let mut out = Vec::new();
        for app in apps.iter() {
            if app.isTerminated() || app.activationPolicy() != NSApplicationActivationPolicy::Regular {
                continue;
            }
            let (Some(id), Some(name)) = (app.bundleIdentifier(), app.localizedName()) else {
                continue;
            };
            out.push(RunningApp { id: id.to_string(), name: name.to_string() });
        }
        Ok(out)
    }
}

#[cfg(windows)]
mod platform {
    use super::RunningApp;
    use windows::core::PWSTR;
    use windows::Win32::Foundation::{BOOL, CloseHandle, HWND, LPARAM};
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindow, GetWindowThreadProcessId, IsWindowVisible, GW_OWNER,
    };

    /// Programs that have a visible top-level window, like the apps on the taskbar.
    pub fn running_apps() -> Result<Vec<RunningApp>, String> {
        let mut pids: Vec<u32> = Vec::new();
        unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> BOOL {
            let pids = &mut *(data.0 as *mut Vec<u32>);
            let owned = GetWindow(hwnd, GW_OWNER).map(|owner| !owner.is_invalid()).unwrap_or(false);
            if IsWindowVisible(hwnd).as_bool() && !owned {
                let mut pid = 0u32;
                GetWindowThreadProcessId(hwnd, Some(&mut pid));
                if pid != 0 && !pids.contains(&pid) {
                    pids.push(pid);
                }
            }
            BOOL(1)
        }
        unsafe {
            EnumWindows(Some(collect), LPARAM(&mut pids as *mut Vec<u32> as isize))
                .map_err(|err| err.to_string())?;
        }
        let mut out = Vec::new();
        for pid in pids {
            let Some(path) = image_path(pid) else { continue };
            let file = path.rsplit(['\\', '/']).next().unwrap_or("").to_string();
            if file.is_empty() || is_shell(&file) {
                continue;
            }
            let name = file.strip_suffix(".exe").or_else(|| file.strip_suffix(".EXE")).unwrap_or(&file).to_string();
            out.push(RunningApp { id: file.to_ascii_lowercase(), name });
        }
        Ok(out)
    }

    fn image_path(pid: u32) -> Option<String> {
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buffer = [0u16; 1024];
            let mut len = buffer.len() as u32;
            let result = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut len);
            let _ = CloseHandle(handle);
            result.ok()?;
            Some(String::from_utf16_lossy(&buffer[..len as usize]))
        }
    }

    /// Windows' own shell windows, which are always there.
    fn is_shell(file: &str) -> bool {
        matches!(
            file.to_ascii_lowercase().as_str(),
            "explorer.exe" | "applicationframehost.exe" | "textinputhost.exe" | "shellexperiencehost.exe" | "searchhost.exe" | "startmenuexperiencehost.exe" | "systemsettings.exe"
        )
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::RunningApp;
    use std::fs;
    use std::os::unix::fs::MetadataExt;

    /// The person's own programs that run in their desktop session (they have a display
    /// in their environment), named as the kernel names them.
    pub fn running_apps() -> Result<Vec<RunningApp>, String> {
        let uid = unsafe { libc::getuid() };
        let entries = fs::read_dir("/proc").map_err(|err| format!("Couldn't list open apps: {err}"))?;
        let mut out = Vec::new();
        for entry in entries.flatten() {
            let is_process = entry.file_name().to_str().is_some_and(|pid| pid.bytes().all(|b| b.is_ascii_digit()));
            if !is_process {
                continue;
            }
            let dir = entry.path();
            if fs::metadata(&dir).map(|meta| meta.uid() != uid).unwrap_or(true) {
                continue;
            }
            let Ok(environ) = fs::read(dir.join("environ")) else { continue };
            let graphical = environ
                .split(|b| *b == 0)
                .any(|var| var.starts_with(b"DISPLAY=") || var.starts_with(b"WAYLAND_DISPLAY="));
            if !graphical {
                continue;
            }
            let Ok(comm) = fs::read_to_string(dir.join("comm")) else { continue };
            let comm = comm.trim().to_string();
            if comm.is_empty() || is_session_helper(&comm) {
                continue;
            }
            out.push(RunningApp { id: comm.clone(), name: comm });
        }
        Ok(out)
    }

    /// Shells and session plumbing that run in every desktop session.
    fn is_session_helper(comm: &str) -> bool {
        matches!(comm, "bash" | "zsh" | "fish" | "sh" | "dbus-daemon" | "dbus-launch" | "systemd" | "pipewire" | "wireplumber" | "pipewire-pulse" | "gnome-shell" | "plasmashell" | "kwin_wayland" | "kwin_x11" | "Xwayland" | "at-spi-bus-laun" | "at-spi2-registr" | "xdg-desktop-por" | "xdg-document-po" | "xdg-permission-" | "gvfsd" | "ibus-daemon" | "sleep" | "ssh-agent" | "gpg-agent")
            || comm.starts_with("gvfs")
            || comm.starts_with("gsd-")
            || comm.starts_with("evolution-")
    }
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
mod platform {
    use super::RunningApp;

    pub fn running_apps() -> Result<Vec<RunningApp>, String> {
        Ok(Vec::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(id: &str, name: &str) -> RunningApp {
        RunningApp { id: id.into(), name: name.into() }
    }

    #[test]
    fn tidy_sorts_by_name_drops_raven_and_repeats() {
        let apps = tidy(Ok(vec![
            app("org.blender", "Blender"),
            app("app.raven.desktop", "Raven"),
            app("com.apple.Music", "Music"),
            app("org.blender", "Blender"),
            app(" ", "Nameless"),
            app("x", "  "),
            app("chess", "chess"),
        ]))
        .unwrap();
        assert_eq!(apps, vec![app("org.blender", "Blender"), app("chess", "chess"), app("com.apple.Music", "Music")]);
    }

    #[test]
    fn tidy_cuts_long_names() {
        let apps = tidy(Ok(vec![app("long", &"a".repeat(100))])).unwrap();
        assert_eq!(apps[0].name.chars().count(), 64);
    }
}
