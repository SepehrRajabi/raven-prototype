//! The apps that are open on this computer, for the activity a person may choose to share.
//!
//! The page asks only while the person has activity sharing on, or while they are picking
//! apps to add. It matches the list against the apps they added and sends the server the
//! name of one of those, or nothing. The list itself never leaves the device. Window
//! titles and what is inside an app are never read. On Linux the command each program was
//! started with is compared with the app menu, and not kept (`activity/linux.rs`).

// Its tests run on any Unix, against a pretend /proc.
#[cfg(any(target_os = "linux", all(test, unix)))]
mod linux;

#[derive(serde::Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RunningApp {
    /// Stable across launches: the bundle identifier on macOS, the program's file name on
    /// Windows, the menu entry's name on Linux.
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

/// Why this computer can't see which apps are open, or nothing when it can. The page asks
/// once, to say so beside the switch instead of failing every 15 seconds.
#[tauri::command]
pub fn activity_unavailable() -> Option<String> {
    crate::sandbox::in_flatpak().then(|| FLATPAK_HIDES_APPS.to_string())
}

/// Flatpak starts Raven in a sandbox of its own, where /proc shows only Raven's processes
/// and the host's app menu is not there to compare them with.
const FLATPAK_HIDES_APPS: &str =
    "Raven installed with Flatpak can’t see which apps are open: Flatpak keeps it from looking at other programs.";

fn tidy(apps: Result<Vec<RunningApp>, String>) -> Result<Vec<RunningApp>, String> {
    let mut apps: Vec<RunningApp> = apps?
        .into_iter()
        .filter_map(|app| {
            let id = app.id.trim().to_string();
            let name = app.name.trim().chars().take(64).collect::<String>();
            (!id.is_empty() && !name.is_empty() && !is_raven(&id)).then_some(RunningApp { id, name })
        })
        .collect();
    let mut seen = std::collections::HashSet::new();
    apps.retain(|app| seen.insert(app.id.clone()));
    apps.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then(a.id.cmp(&b.id)));
    Ok(apps)
}

fn is_raven(id: &str) -> bool {
    let id = id.to_ascii_lowercase();
    id == "app.raven.desktop" || id == "raven" || id == "raven-desktop" || id == "raven-desktop.exe" || id == "raven.exe"
}

#[cfg(target_os = "macos")]
mod platform {
    use super::RunningApp;
    use objc2_app_kit::{NSApplicationActivationPolicy, NSWorkspace};

    /// Apps with a Dock icon. NSWorkspace needs no permission and is safe off the main
    /// thread.
    pub fn running_apps() -> Result<Vec<RunningApp>, String> {
        // The worker thread has no pool of its own, and this runs every 15 seconds.
        objc2::rc::autoreleasepool(|_| {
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
        })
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
        EnumChildWindows, EnumWindows, GetClassNameW, GetWindow, GetWindowThreadProcessId, IsWindowVisible, GW_OWNER,
    };

    /// Programs that have a visible top-level window, like the apps on the taskbar.
    ///
    /// A Store app's window belongs to the system's frame host, with the app's own window
    /// inside it while it is open. Minimised or suspended, the app's window is outside the
    /// frame and hidden in a way `IsWindowVisible` does not see, so it does not count.
    pub fn running_apps() -> Result<Vec<RunningApp>, String> {
        let mut pids: Vec<u32> = Vec::new();
        unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> BOOL {
            let pids = &mut *(data.0 as *mut Vec<u32>);
            let owned = GetWindow(hwnd, GW_OWNER).map(|owner| !owner.is_invalid()).unwrap_or(false);
            if IsWindowVisible(hwnd).as_bool() && !owned {
                let pid = match class_name(hwnd).as_str() {
                    "Windows.UI.Core.CoreWindow" => 0,
                    "ApplicationFrameWindow" => framed_pid(hwnd),
                    _ => window_pid(hwnd),
                };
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

    unsafe fn window_pid(hwnd: HWND) -> u32 {
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        pid
    }

    unsafe fn class_name(hwnd: HWND) -> String {
        let mut buffer = [0u16; 64];
        let len = GetClassNameW(hwnd, &mut buffer).max(0) as usize;
        String::from_utf16_lossy(&buffer[..len])
    }

    /// The process of the app inside a Store app's frame, or 0 when the frame is empty.
    unsafe fn framed_pid(frame: HWND) -> u32 {
        struct Search {
            host: u32,
            found: u32,
        }
        unsafe extern "system" fn visit(hwnd: HWND, data: LPARAM) -> BOOL {
            let search = &mut *(data.0 as *mut Search);
            let pid = window_pid(hwnd);
            if pid != 0 && pid != search.host {
                search.found = pid;
                return BOOL(0);
            }
            BOOL(1)
        }
        let mut search = Search { host: window_pid(frame), found: 0 };
        // Its result says nothing: stopping early looks like a failure.
        let _ = EnumChildWindows(frame, Some(visit), LPARAM(&mut search as *mut Search as isize));
        search.found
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
    use super::{linux, RunningApp};

    pub fn running_apps() -> Result<Vec<RunningApp>, String> {
        if crate::sandbox::in_flatpak() {
            return Err(super::FLATPAK_HIDES_APPS.to_string());
        }
        let uid = unsafe { libc::getuid() };
        linux::running_apps(std::path::Path::new("/proc"), uid, &linux::entry_dirs(|name| std::env::var_os(name)))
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
            // The same app again under another name that sorts elsewhere.
            app("com.apple.Music", "A player"),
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
