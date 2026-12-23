//! Making sure a Raven that cannot start says why, instead of closing or staying empty.
//!
//! Three things are watched, from the first line of `run()` until the page has loaded:
//! what Raven needs before it can open a window at all (`begin`), an error or panic while
//! it starts (`begin`, `fail`), and the page itself, whose process can end or never load
//! (`watch`). On Linux missing libraries are caught before this code can run, by
//! infra/release/linux/raven-startup.sh in the AppImage.
//!
//! What was found goes to a window, to stderr and to `startup.log` in the app's log
//! directory. Nothing is sent anywhere. Parts Raven can do without never stop it here;
//! they are listed by `system_check.rs`.

use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::AppHandle;

#[cfg(target_os = "linux")]
use crate::startup_window::{Choice, Problem};
#[cfg(not(target_os = "linux"))]
pub use fallback_types::{Choice, Problem};

/// How long the page may take. Long enough for a slow disk just after signing in.
const PAGE_TIMEOUT: Duration = Duration::from_secs(20);
const IDENTIFIER: &str = "app.raven.desktop";

/// The page's own program is running.
static PAGE_READY: AtomicBool = AtomicBool::new(false);
/// One window at a time: a panic often follows another failure.
static TELLING: AtomicBool = AtomicBool::new(false);

/// The page says it is running. From here on its own error handling takes over.
#[tauri::command]
pub fn startup_page_ready() {
    PAGE_READY.store(true, Ordering::SeqCst);
    dismiss_waiting();
}

/// Call first in `run()`.
pub fn begin() {
    #[cfg(target_os = "linux")]
    {
        linux::apply_software_drawing();
        linux::keep_recent_stderr();
    }
    let previous = std::panic::take_hook();
    let main_thread = std::thread::current().id();
    std::panic::set_hook(Box::new(move |info| {
        previous(info);
        // Other threads report their own failures; only this one ends Raven.
        if !PAGE_READY.load(Ordering::SeqCst) && std::thread::current().id() == main_thread {
            fail(Problem {
                title: "Raven can’t start".into(),
                cause: "Raven stopped because of an error while it was starting.".into(),
                fix: "Try again. If it happens every time, report it with the text below.".into(),
                detail: info.to_string(),
                ..Default::default()
            });
        }
    }));
    #[cfg(target_os = "linux")]
    if let Some(problem) = linux::display_problem() {
        fail(problem);
    }
    #[cfg(windows)]
    while let Some(problem) = windows_ui::missing_parts() {
        record(&problem);
        match windows_ui::ask(&problem) {
            Choice::Retry => continue,
            _ => std::process::exit(1),
        }
    }
}

/// Raven could not be built. Tells the person and ends or restarts it.
pub fn build_failed(error: &tauri::Error) -> ! {
    fail(Problem {
        title: "Raven can’t start".into(),
        cause: "Raven’s window could not be created.".into(),
        fix: "Try again. If it happens every time, report it with the text below.".into(),
        detail: error.to_string(),
        ..Default::default()
    })
}

/// Tells the person what stopped Raven, before its event loop runs, and never returns.
fn fail(problem: Problem) -> ! {
    record(&problem);
    if TELLING.swap(true, Ordering::SeqCst) {
        std::process::exit(1);
    }
    #[cfg(target_os = "linux")]
    let choice = crate::startup_window::ask(problem.clone()).unwrap_or_else(|| {
        linux::notify(&problem);
        Choice::Close
    });
    #[cfg(windows)]
    let choice = windows_ui::ask(&problem);
    #[cfg(not(any(target_os = "linux", windows)))]
    let choice = Choice::Close;
    act_on(choice, None);
    std::process::exit(1)
}

/// Does what the person chose. `app` is there once the event loop runs.
fn act_on(choice: Choice, app: Option<&AppHandle>) {
    match choice {
        Choice::Wait => return,
        Choice::Close => {}
        #[cfg(target_os = "linux")]
        Choice::SoftwareDrawing => {
            if let Err(err) = linux::set_software_drawing(true) {
                eprintln!("[raven] software drawing could not be saved: {err}");
            }
            start_again();
        }
        #[cfg(not(target_os = "linux"))]
        Choice::SoftwareDrawing => start_again(),
        Choice::Retry => start_again(),
    }
    match app {
        // Leaves the rooms on the way out.
        Some(app) => app.exit(if choice == Choice::Close { 1 } else { 0 }),
        None => std::process::exit(1),
    }
}

/// A new Raven, from its very first step: for the AppImage that includes the check of the
/// system's libraries.
fn start_again() {
    let program = std::env::var_os("APPIMAGE")
        .or_else(|| std::env::var_os("RAVEN_APPRUN"))
        .map(PathBuf::from)
        .filter(|path| cfg!(target_os = "linux") && path.is_file())
        .or_else(|| std::env::current_exe().ok());
    let Some(program) = program else { return };
    if let Err(err) = std::process::Command::new(program).args(std::env::args_os().skip(1)).spawn() {
        eprintln!("[raven] could not start again: {err}");
    }
}

fn record(problem: &Problem) {
    let text = problem.as_text();
    eprintln!("[raven] {text}");
    let Some(dir) = log_dir() else { return };
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("startup.log")) {
        let _ = writeln!(file, "[{}] {text}", crate::diagnostics::timestamp());
    }
}

/// The app's log directory (`app_log_dir`), worked out without an app to ask.
fn log_dir() -> Option<PathBuf> {
    let home = |key: &str| std::env::var_os(key).map(PathBuf::from).filter(|path| path.is_absolute());
    if cfg!(windows) {
        Some(home("LOCALAPPDATA")?.join(IDENTIFIER).join("logs"))
    } else if cfg!(target_os = "macos") {
        Some(home("HOME")?.join("Library/Logs").join(IDENTIFIER))
    } else {
        let data = home("XDG_DATA_HOME").or_else(|| Some(home("HOME")?.join(".local/share")))?;
        Some(data.join(IDENTIFIER).join("logs"))
    }
}

/// Watches the main window's page while it loads. Development builds are left alone: there
/// the page comes from a server that may not be up yet.
pub fn watch(app: &AppHandle) {
    #[cfg(target_os = "linux")]
    linux::watch_web_process(app);
    if tauri::is_dev() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(PAGE_TIMEOUT).await;
        if PAGE_READY.load(Ordering::SeqCst) || TELLING.load(Ordering::SeqCst) {
            return;
        }
        tell(&app, page_timeout_problem());
    });
}

fn page_timeout_problem() -> Problem {
    #[cfg(target_os = "linux")]
    let detail = linux::recent_stderr();
    #[cfg(not(target_os = "linux"))]
    let detail = String::new();
    Problem {
        title: "Raven is taking too long to open".into(),
        cause: format!(
            "Raven started, but its window has been empty for {} seconds. {} draws it, and has not finished loading.",
            PAGE_TIMEOUT.as_secs(),
            web_view_name()
        ),
        fix: if cfg!(target_os = "linux") {
            "A busy computer can cause this, so waiting may be enough. If it stays empty, the graphics driver may be the reason: software drawing works without it.".into()
        } else {
            "A busy computer can cause this, so waiting may be enough. If it stays empty, try again.".into()
        },
        detail,
        offer_software_drawing: cfg!(target_os = "linux"),
        still_trying: true,
        ..Default::default()
    }
}

pub fn web_view_name() -> String {
    let name = if cfg!(windows) {
        "Microsoft Edge WebView2"
    } else if cfg!(target_os = "linux") {
        "WebKitGTK"
    } else {
        "WebKit"
    };
    match tauri::webview_version() {
        Ok(version) => format!("{name} {version}"),
        Err(_) => name.to_string(),
    }
}

/// Tells the person while Raven's event loop runs.
fn tell(app: &AppHandle, problem: Problem) {
    if TELLING.swap(true, Ordering::SeqCst) {
        return;
    }
    record(&problem);
    #[cfg(target_os = "linux")]
    linux::tell(app.clone(), problem);
    #[cfg(windows)]
    {
        let app = app.clone();
        std::thread::spawn(move || {
            let choice = windows_ui::ask(&problem);
            TELLING.store(false, Ordering::SeqCst);
            if !PAGE_READY.load(Ordering::SeqCst) {
                act_on(choice, Some(&app));
            }
        });
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    {
        let _ = (app, act_on as fn(Choice, Option<&AppHandle>));
        TELLING.store(false, Ordering::SeqCst);
    }
}

/// The page came up after all, so the window asking whether to wait goes away.
fn dismiss_waiting() {
    if TELLING.load(Ordering::SeqCst) {
        #[cfg(target_os = "linux")]
        linux::dismiss();
        #[cfg(windows)]
        windows_ui::dismiss();
    }
}

#[cfg(not(target_os = "linux"))]
mod fallback_types {
    /// The same shape as `startup_window::Problem`, which is GTK and only built on Linux.
    #[derive(Clone, Debug, Default, PartialEq, Eq)]
    pub struct Problem {
        pub title: String,
        pub cause: String,
        pub fix: String,
        pub command: String,
        pub detail: String,
        pub offer_software_drawing: bool,
        pub still_trying: bool,
    }

    impl Problem {
        pub fn as_text(&self) -> String {
            [&self.title, &self.cause, &self.fix, &self.command, &self.detail]
                .into_iter()
                .map(|part| part.trim())
                .filter(|part| !part.is_empty())
                .collect::<Vec<_>>()
                .join("\n")
        }
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    #[allow(dead_code)]
    pub enum Choice {
        Retry,
        SoftwareDrawing,
        Wait,
        Close,
    }
}

/// WebKit prints this, then ends the process that draws the page.
#[cfg(any(target_os = "linux", test))]
fn is_last_words(line: &str) -> bool {
    line.contains("EGL") && line.trim_end().ends_with("Aborting...")
}

/// What the end of the page's process means, from what it printed on the way out.
#[cfg(any(target_os = "linux", test))]
fn web_process_problem(web_view: &str, out_of_memory: bool, printed: &[String], software_drawing: bool) -> Problem {
    // Only lines that are fatal by themselves name a cause. Mesa and GLib warn about things
    // that work regardless ("DRI3 error", a GIO module with an "undefined symbol"), and a
    // wrong cause is worse than none.
    let fatal = |is_fatal: &dyn Fn(&str) -> bool| {
        printed.iter().map(|line| line.trim()).filter(|line| is_fatal(line)).collect::<Vec<_>>().join("\n")
    };
    let left = "If you were in a call, Raven has left it.";
    let not_loading = fatal(&|line| line.contains("error while loading shared libraries") || line.contains("symbol lookup error"));
    if !not_loading.is_empty() {
        return Problem {
            title: "Raven can’t draw its window".into(),
            cause: format!("{web_view}, which draws it, could not load a library it needs. {left}"),
            fix: "Update your system, then try again. If it stays, report it with the text below.".into(),
            detail: not_loading,
            ..Default::default()
        };
    }
    if out_of_memory {
        return Problem {
            title: "Raven’s window ran out of memory".into(),
            cause: format!("{web_view}, which draws it, used more memory than it may and was ended. {left}"),
            fix: "Close other programs, then try again.".into(),
            ..Default::default()
        };
    }
    let graphics = fatal(&is_last_words);
    if !graphics.is_empty() {
        return Problem {
            title: "Raven can’t draw its window".into(),
            cause: format!("{web_view}, which draws it, could not use this computer’s graphics. {left}"),
            fix: if software_drawing {
                "Raven is already drawing without the graphics card, and that failed too. Update or reinstall your graphics driver (Mesa or NVIDIA), then try again.".into()
            } else {
                "Start with software drawing: Raven then draws without the graphics card, which uses more of the processor. Updating the graphics driver (Mesa or NVIDIA) may fix the cause.".into()
            },
            detail: graphics,
            offer_software_drawing: !software_drawing,
            ..Default::default()
        };
    }
    Problem {
        title: "Raven’s window stopped".into(),
        cause: format!("{web_view}, which draws it, crashed. {left}"),
        fix: if software_drawing {
            "Try again. If it happens again, report it with the text below.".into()
        } else {
            "Try again. If it happens again, start with software drawing: a graphics driver may be the reason.".into()
        },
        detail: printed.iter().rev().take(12).rev().map(|line| line.trim()).collect::<Vec<_>>().join("\n"),
        offer_software_drawing: !software_drawing,
        ..Default::default()
    }
}

#[cfg(target_os = "linux")]
pub mod linux {
    use std::cell::RefCell;
    use std::collections::VecDeque;
    use std::fs::File;
    use std::io::{BufRead, BufReader, Write};
    use std::os::fd::FromRawFd;
    use std::path::PathBuf;
    use std::sync::{Mutex, OnceLock};

    use gtk::prelude::*;
    use tauri::Manager;

    use super::*;

    /// The last lines of stderr, Raven's and WebKit's: WebKit says why it ends only there.
    static STDERR: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());
    const KEPT_LINES: usize = 40;
    static APP: OnceLock<AppHandle> = OnceLock::new();

    thread_local! {
        static OPEN: RefCell<Option<gtk::Dialog>> = const { RefCell::new(None) };
    }

    /// Copies stderr through a pipe, so its last lines can be shown. Everything still
    /// reaches the terminal. Without the pipe Raven runs the same and only shows less.
    pub fn keep_recent_stderr() {
        // SAFETY: plain descriptor calls with checked results; the descriptors made here are
        // owned by the `File`s below or live as long as the process.
        let (reader, terminal) = unsafe {
            let mut ends = [0; 2];
            if libc::pipe2(ends.as_mut_ptr(), libc::O_CLOEXEC) != 0 {
                return;
            }
            let terminal = libc::fcntl(2, libc::F_DUPFD_CLOEXEC, 3);
            if terminal < 0 || libc::dup2(ends[1], 2) < 0 {
                libc::close(ends[0]);
                libc::close(ends[1]);
                return;
            }
            libc::close(ends[1]);
            (File::from_raw_fd(ends[0]), File::from_raw_fd(terminal))
        };
        std::thread::spawn(move || {
            let mut terminal = terminal;
            let mut reader = BufReader::new(reader);
            let mut line = Vec::new();
            // Never stops reading, whatever the terminal does: a full pipe would block
            // everything that prints.
            while reader.read_until(b'\n', &mut line).is_ok_and(|read| read > 0) {
                let _ = terminal.write_all(&line);
                let text = String::from_utf8_lossy(&line).trim_end().chars().take(400).collect::<String>();
                line.clear();
                // Raven's own reports would only repeat what the window says.
                if text.is_empty() || text.starts_with("[raven]") {
                    continue;
                }
                let fatal = is_last_words(&text);
                let mut kept = STDERR.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                if kept.len() == KEPT_LINES {
                    kept.pop_front();
                }
                kept.push_back(text);
                drop(kept);
                // The process itself can linger for many seconds after this, while the
                // system writes its crash dump. Don't leave the window empty that long.
                if let (true, Some(app)) = (fatal, APP.get()) {
                    page_process_ended(app, false);
                }
            }
        });
    }

    fn stderr_lines() -> Vec<String> {
        STDERR.lock().unwrap_or_else(std::sync::PoisonError::into_inner).iter().cloned().collect()
    }

    pub fn recent_stderr() -> String {
        let lines = stderr_lines();
        lines[lines.len().saturating_sub(12)..].join("\n")
    }

    /// `None` when a window can be opened.
    pub fn display_problem() -> Option<Problem> {
        gtk::init().is_err().then(|| {
            let value = |key: &str| std::env::var(key).ok().filter(|value| !value.is_empty());
            let (x11, wayland, backend) = (value("DISPLAY"), value("WAYLAND_DISPLAY"), value("GDK_BACKEND"));
            let cause = match (&x11, &wayland) {
                (None, None) => "There is no desktop to open a window on: neither DISPLAY nor WAYLAND_DISPLAY is set.".to_string(),
                _ => format!(
                    "The desktop did not let Raven open a window (DISPLAY is {}, WAYLAND_DISPLAY is {}, GDK_BACKEND is {}).",
                    x11.as_deref().unwrap_or("not set"),
                    wayland.as_deref().unwrap_or("not set"),
                    backend.as_deref().unwrap_or("not set"),
                ),
            };
            Problem {
                title: "Raven can’t open a window".into(),
                cause,
                fix: "Start Raven from a terminal inside your desktop session, as the user who is signed in there.".into(),
                ..Default::default()
            }
        })
    }

    /// For when no window opens at all.
    pub fn notify(problem: &Problem) {
        let _ = std::process::Command::new(crate::audio::capture::platform::linux::system_tool("notify-send"))
            .args(["--app-name=Raven", "--urgency=critical", &problem.title, &format!("{}\n{}", problem.cause, problem.fix)])
            .stderr(std::process::Stdio::null())
            .spawn();
    }

    pub fn tell(app: AppHandle, problem: Problem) {
        // Straight to GTK's loop: Tauri's own queue does not run while a page is stuck.
        gtk::glib::idle_add_once(move || {
            if problem.still_trying && PAGE_READY.load(Ordering::SeqCst) {
                TELLING.store(false, Ordering::SeqCst);
                return;
            }
            let dialog = crate::startup_window::open(problem, move |choice| {
                TELLING.store(false, Ordering::SeqCst);
                OPEN.with(|open| open.borrow_mut().take());
                act_on(choice, Some(&app));
            });
            OPEN.with(|open| *open.borrow_mut() = Some(dialog));
        });
    }

    pub fn dismiss() {
        gtk::glib::idle_add_once(|| {
            let dialog = OPEN.with(|open| open.borrow().clone());
            if let Some(dialog) = dialog {
                // As if closed by hand, which for this window means waiting on.
                dialog.response(gtk::ResponseType::DeleteEvent);
            }
        });
    }

    /// When the process that draws the page ends, the window stays empty and nothing says so.
    pub fn watch_web_process(app: &AppHandle) {
        use webkit2gtk::{WebProcessTerminationReason, WebViewExt};

        let _ = APP.set(app.clone());
        let Some(window) = app.get_webview_window("main") else { return };
        let app = app.clone();
        let watching = window.with_webview(move |webview| {
            webview.inner().connect_web_process_terminated(move |_, reason| {
                let out_of_memory = reason == WebProcessTerminationReason::ExceededMemoryLimit;
                page_process_ended(&app, out_of_memory);
            });
        });
        if let Err(err) = watching {
            eprintln!("[raven] could not watch the page's process: {err}");
        }
    }

    fn page_process_ended(app: &AppHandle, out_of_memory: bool) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            // Nobody should stay audible behind an empty window.
            crate::diagnostics::end_call_before_reload(&app).await;
            let problem = web_process_problem(&web_view_name(), out_of_memory, &stderr_lines(), software_drawing());
            super::tell(&app, problem);
        });
    }

    fn software_drawing_file() -> Option<PathBuf> {
        let absolute = |key: &str| std::env::var_os(key).map(PathBuf::from).filter(|path| path.is_absolute());
        let config = absolute("XDG_CONFIG_HOME").or_else(|| Some(absolute("HOME")?.join(".config")))?;
        Some(config.join(IDENTIFIER).join("software-drawing"))
    }

    /// Whether Raven draws without the graphics card, by the person's choice.
    pub fn software_drawing() -> bool {
        software_drawing_file().is_some_and(|file| file.exists())
    }

    pub fn set_software_drawing(on: bool) -> std::io::Result<()> {
        let file = software_drawing_file().ok_or_else(|| std::io::Error::other("HOME is not set"))?;
        if on {
            if let Some(dir) = file.parent() {
                std::fs::create_dir_all(dir)?;
            }
            std::fs::write(file, "Raven draws without the graphics card while this file exists.\n")
        } else {
            match std::fs::remove_file(file) {
                Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(err),
                _ => Ok(()),
            }
        }
    }

    /// Before any other thread exists and before GTK and WebKit read these.
    pub fn apply_software_drawing() {
        // Raven started again by itself inherits them, so turning it off has to clear them.
        const VARIABLES: [&str; 3] = ["LIBGL_ALWAYS_SOFTWARE", "WEBKIT_DISABLE_DMABUF_RENDERER", "WEBKIT_DISABLE_COMPOSITING_MODE"];
        const SET_BY_RAVEN: &str = "RAVEN_SOFTWARE_DRAWING";
        if software_drawing() {
            for variable in VARIABLES {
                std::env::set_var(variable, "1");
            }
            std::env::set_var(SET_BY_RAVEN, "1");
        } else if std::env::var_os(SET_BY_RAVEN).is_some() {
            for variable in VARIABLES {
                std::env::remove_var(variable);
            }
            std::env::remove_var(SET_BY_RAVEN);
        }
    }
}

#[cfg(windows)]
mod windows_ui {
    use std::sync::atomic::{AtomicIsize, Ordering};

    use windows::core::{s, w, HRESULT, PCWSTR};
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM, S_OK, WPARAM};
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    use windows::Win32::UI::Controls::{
        TASKDIALOGCONFIG, TASKDIALOGCONFIG_0, TASKDIALOG_BUTTON, TASKDIALOG_NOTIFICATIONS, TDF_ALLOW_DIALOG_CANCELLATION,
        TDF_EXPAND_FOOTER_AREA, TDF_SIZE_TO_CONTENT, TDN_CREATED, TD_ERROR_ICON,
    };
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, PostMessageW, IDCANCEL, IDRETRY, MB_ICONERROR, MB_RETRYCANCEL, SW_SHOWNORMAL, WM_CLOSE,
    };

    use super::{Choice, Problem};

    /// Microsoft's own installer for WebView2, the one Raven's installer uses.
    const WEBVIEW2_DOWNLOAD: PCWSTR = w!("https://go.microsoft.com/fwlink/p/?LinkId=2124703");
    const OPTIONAL_FEATURES: PCWSTR = w!("ms-settings:optionalfeatures");
    const RETRY: i32 = 101;
    const FIX: i32 = 102;
    const WAIT: i32 = 103;
    const CLOSE: i32 = 104;

    static OPEN: AtomicIsize = AtomicIsize::new(0);

    /// What Windows itself does not have. Raven links to Media Foundation when it is first
    /// used (see build.rs), so that this can be said at all.
    pub fn missing_parts() -> Option<Problem> {
        let missing: Vec<&str> = [("mfplat.dll", w!("mfplat.dll")), ("mf.dll", w!("mf.dll")), ("mfreadwrite.dll", w!("mfreadwrite.dll"))]
            .into_iter()
            // SAFETY: a system library by name; it stays loaded, as Raven uses it.
            .filter(|(_, name)| unsafe { LoadLibraryW(*name) }.is_err())
            .map(|(name, _)| name)
            .collect();
        if !missing.is_empty() {
            return Some(Problem {
                title: "Raven can’t start".into(),
                cause: "Windows’ Media Feature Pack is not installed. Raven uses it for cameras and video. “N” editions of Windows leave it out.".into(),
                fix: "Open Optional features, choose to add a feature, install Media Feature Pack and restart Windows. Then start Raven again.".into(),
                command: "Open Optional features".into(),
                detail: format!("Not found: {}", missing.join(", ")),
                ..Default::default()
            });
        }
        tauri::webview_version().err().map(|error| Problem {
            title: "Raven can’t start".into(),
            cause: "Microsoft Edge WebView2 is not installed, or is damaged. Raven’s window is drawn with it.".into(),
            fix: "Install it from Microsoft, then choose “Try again”.".into(),
            command: "Download WebView2".into(),
            detail: error.to_string(),
            ..Default::default()
        })
    }

    type TaskDialogIndirect =
        unsafe extern "system" fn(*const TASKDIALOGCONFIG, *mut i32, *mut i32, *mut BOOL) -> HRESULT;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    /// Shows it and waits. On Windows `command` is the label of a button that opens the fix.
    pub fn ask(problem: &Problem) -> Choice {
        loop {
            match show(problem) {
                Some(FIX) => {
                    let target = if problem.command.contains("WebView2") { WEBVIEW2_DOWNLOAD } else { OPTIONAL_FEATURES };
                    // SAFETY: constant, null-terminated strings.
                    unsafe { ShellExecuteW(None, w!("open"), target, None, None, SW_SHOWNORMAL) };
                }
                Some(RETRY) => return Choice::Retry,
                Some(WAIT) => return Choice::Wait,
                Some(_) if problem.still_trying => return Choice::Wait,
                Some(_) => return Choice::Close,
                None => return message_box(problem),
            }
        }
    }

    unsafe extern "system" fn created(window: HWND, message: TASKDIALOG_NOTIFICATIONS, _: WPARAM, _: LPARAM, _: isize) -> HRESULT {
        if message == TDN_CREATED {
            OPEN.store(window.0 as isize, Ordering::SeqCst);
        }
        S_OK
    }

    pub fn dismiss() {
        let window = OPEN.swap(0, Ordering::SeqCst);
        if window != 0 {
            // SAFETY: posting to a window that is gone fails and does nothing.
            let _ = unsafe { PostMessageW(HWND(window as *mut _), WM_CLOSE, WPARAM(0), LPARAM(0)) };
        }
    }

    /// The button pressed, or `None` where this kind of window is not available.
    fn show(problem: &Problem) -> Option<i32> {
        let title = wide("Raven");
        let heading = wide(&problem.title);
        let content = wide(&format!("{}\n\n{}", problem.cause, problem.fix));
        let detail = wide(&problem.detail);
        let fix = wide(&problem.command);
        let mut buttons = vec![TASKDIALOG_BUTTON { nButtonID: RETRY, pszButtonText: w!("Try again") }];
        if !problem.command.is_empty() {
            buttons.push(TASKDIALOG_BUTTON { nButtonID: FIX, pszButtonText: PCWSTR(fix.as_ptr()) });
        }
        if problem.still_trying {
            buttons.push(TASKDIALOG_BUTTON { nButtonID: WAIT, pszButtonText: w!("Keep waiting") });
        }
        buttons.push(TASKDIALOG_BUTTON { nButtonID: CLOSE, pszButtonText: w!("Close Raven") });
        let config = TASKDIALOGCONFIG {
            cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
            dwFlags: TDF_ALLOW_DIALOG_CANCELLATION | TDF_EXPAND_FOOTER_AREA | TDF_SIZE_TO_CONTENT,
            pszWindowTitle: PCWSTR(title.as_ptr()),
            Anonymous1: TASKDIALOGCONFIG_0 { pszMainIcon: TD_ERROR_ICON },
            pszMainInstruction: PCWSTR(heading.as_ptr()),
            pszContent: PCWSTR(content.as_ptr()),
            cButtons: buttons.len() as u32,
            pButtons: buttons.as_ptr(),
            nDefaultButton: if problem.command.is_empty() { RETRY } else { FIX },
            pszExpandedInformation: if problem.detail.is_empty() { PCWSTR::null() } else { PCWSTR(detail.as_ptr()) },
            pfCallback: Some(created),
            ..Default::default()
        };
        let mut pressed = 0;
        // SAFETY: the function is looked up by name with the signature Windows documents (only
        // version 6 of the library has it, so it is not linked), and everything `config`
        // points at outlives the call.
        let shown = unsafe {
            let library = LoadLibraryW(w!("comctl32.dll")).ok()?;
            let function: TaskDialogIndirect = std::mem::transmute(GetProcAddress(library, s!("TaskDialogIndirect"))?);
            function(&config, &mut pressed, std::ptr::null_mut(), std::ptr::null_mut())
        };
        OPEN.store(0, Ordering::SeqCst);
        shown.is_ok().then_some(pressed)
    }

    fn message_box(problem: &Problem) -> Choice {
        let mut shown = problem.clone();
        shown.command = String::new();
        let text = wide(&shown.as_text());
        // SAFETY: null-terminated strings that outlive the call.
        let pressed = unsafe { MessageBoxW(None, PCWSTR(text.as_ptr()), w!("Raven"), MB_RETRYCANCEL | MB_ICONERROR) };
        match pressed {
            IDRETRY => Choice::Retry,
            IDCANCEL if problem.still_trying => Choice::Wait,
            _ => Choice::Close,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(text: &[&str]) -> Vec<String> {
        text.iter().map(|line| line.to_string()).collect()
    }

    #[test]
    fn a_graphics_failure_is_named_with_webkits_own_words() {
        let printed = lines(&["Gtk-Message: something else", "Could not create default EGL display: EGL_BAD_PARAMETER. Aborting..."]);
        let problem = web_process_problem("WebKitGTK 2.50", false, &printed, false);
        assert!(problem.cause.contains("graphics"));
        assert_eq!(problem.detail, "Could not create default EGL display: EGL_BAD_PARAMETER. Aborting...");
        assert!(problem.offer_software_drawing);
        assert!(is_last_words(&printed[1]) && !is_last_words("MESA-EGL: warning: DRI3 error"));
        // Offering what is already on would send the person round in circles.
        assert!(!web_process_problem("WebKitGTK", false, &printed, true).offer_software_drawing);
    }

    #[test]
    fn a_library_that_does_not_load_comes_before_graphics() {
        let printed = lines(&["WebKitWebProcess: error while loading shared libraries: libEGL.so.1: cannot open shared object file"]);
        let problem = web_process_problem("WebKitGTK", false, &printed, false);
        assert!(problem.cause.contains("library"));
        assert!(!problem.offer_software_drawing);
    }

    #[test]
    fn a_crash_without_a_word_still_says_what_stopped() {
        let problem = web_process_problem("WebKitGTK 2.50", false, &[], false);
        assert!(problem.cause.contains("WebKitGTK 2.50"));
        // Both were printed on Arch by a Raven that worked.
        let harmless = lines(&["MESA-EGL: warning: DRI3 error: Could not get DRI3 device", "/usr/lib/libcurl.so.4: undefined symbol: nghttp2_option_set"]);
        let problem = web_process_problem("WebKitGTK", false, &harmless, false);
        assert!(problem.cause.contains("crashed"));
        assert!(problem.detail.contains("libcurl"));
        assert!(web_process_problem("WebKitGTK", true, &[], false).cause.contains("memory"));
    }

    #[test]
    fn text_leaves_out_what_is_empty() {
        let problem = Problem { title: "A".into(), fix: "B".into(), ..Default::default() };
        assert_eq!(problem.as_text(), "A\nB");
    }
}
