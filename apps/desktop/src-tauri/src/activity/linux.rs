//! Which installed apps are open on Linux.
//!
//! Process names are no use for this: they are cut to 15 bytes, can change while a program
//! runs, and cover every background service. So this starts from the apps in the person's
//! app menu (their `.desktop` files) and looks for a process that belongs to one: by the
//! name the desktop gave the process group it started (`app-…-<id>-….scope`), or by the
//! program and arguments the entry starts. A program without an entry in the menu is not
//! listed. Command lines are read to compare them and are not kept.

use super::RunningApp;
use std::collections::HashSet;
use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

#[derive(Debug, Clone, PartialEq, Eq)]
struct Entry {
    /// The file's name without `.desktop`, as the desktop names the app.
    id: String,
    name: String,
    /// The program it starts, without its folder.
    program: String,
    /// What it passes to it, without the places for files and links.
    args: Vec<String>,
}

struct Process {
    /// The program's own file name, the name it was started under, and for an interpreter
    /// the script it runs.
    names: Vec<String>,
    argv: Vec<String>,
    /// The app the desktop started it as, when it says.
    scope: Option<String>,
}

/// The folders that hold menu entries, the person's own first.
pub fn entry_dirs(var: impl Fn(&str) -> Option<OsString>) -> Vec<PathBuf> {
    let var = |name: &str| var(name).filter(|value| !value.is_empty());
    let home = var("HOME").map(PathBuf::from);
    let own = var("XDG_DATA_HOME").map(PathBuf::from).or_else(|| home.as_ref().map(|home| home.join(".local/share")));
    let shared = var("XDG_DATA_DIRS").unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    let mut roots: Vec<PathBuf> = own.into_iter().collect();
    roots.extend(std::env::split_paths(&shared));
    // Flatpak and Snap are not in XDG_DATA_DIRS in every session.
    roots.extend(home.map(|home| home.join(".local/share/flatpak/exports/share")));
    roots.push("/var/lib/flatpak/exports/share".into());
    roots.push("/var/lib/snapd/desktop".into());
    let mut seen = HashSet::new();
    roots.into_iter().map(|root| root.join("applications")).filter(|dir| seen.insert(dir.clone())).collect()
}

pub fn running_apps(proc_dir: &Path, uid: u32, dirs: &[PathBuf]) -> Result<Vec<RunningApp>, String> {
    let processes = processes(proc_dir, uid).map_err(|err| format!("Couldn't list open apps: {err}"))?;
    Ok(entries(dirs)
        .into_iter()
        .filter(|entry| processes.iter().any(|process| belongs(process, entry)))
        .map(|entry| RunningApp { id: entry.id, name: entry.name })
        .collect())
}

type Stamp = Vec<(PathBuf, Option<SystemTime>)>;

/// The menu's entries, read again only when a folder has changed.
fn entries(dirs: &[PathBuf]) -> Vec<Entry> {
    static LAST: Mutex<Option<(Stamp, Vec<Entry>)>> = Mutex::new(None);
    let stamp: Stamp = dirs
        .iter()
        .map(|dir| (dir.clone(), fs::metadata(dir).and_then(|meta| meta.modified()).ok()))
        .collect();
    let mut last = LAST.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((seen, entries)) = last.as_ref() {
        if *seen == stamp {
            return entries.clone();
        }
    }
    let entries = read_entries(dirs);
    *last = Some((stamp, entries.clone()));
    entries
}

fn read_entries(dirs: &[PathBuf]) -> Vec<Entry> {
    // The first folder that has an id decides, also when it hides the app.
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for dir in dirs {
        let Ok(files) = fs::read_dir(dir) else { continue };
        for file in files.flatten() {
            let path = file.path();
            if path.extension().is_none_or(|extension| extension != "desktop") {
                continue;
            }
            let Some(id) = path.file_stem().and_then(|stem| stem.to_str()) else { continue };
            if !seen.insert(id.to_string()) {
                continue;
            }
            let Ok(bytes) = fs::read(&path) else { continue };
            out.extend(parse_entry(id, &String::from_utf8_lossy(&bytes)));
        }
    }
    out
}

fn parse_entry(id: &str, text: &str) -> Option<Entry> {
    let (mut name, mut exec) = (None, None);
    let mut in_entry = false;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            in_entry = line == "[Desktop Entry]";
            continue;
        }
        let Some((key, value)) = line.split_once('=') else { continue };
        if !in_entry {
            continue;
        }
        match (key.trim(), value.trim()) {
            ("Type", kind) if kind != "Application" => return None,
            ("NoDisplay" | "Hidden", "true") => return None,
            ("Name", value) => name = Some(value.to_string()),
            ("Exec", value) => exec = Some(value),
            _ => {}
        }
    }
    let mut words = split_exec(exec?).into_iter().peekable();
    // `env NAME=value program` starts program.
    if words.peek().is_some_and(|word| file_name(word) == "env") {
        words.next();
        while words.next_if(|word| word.starts_with('-') || word.contains('=')).is_some() {}
    }
    let program = file_name(&words.next()?).to_string();
    let args: Vec<String> = words.filter(|word| !is_field_code(word)).collect();
    if program.is_empty() || program == "raven-desktop" || (args.is_empty() && is_interpreter(&program)) {
        return None;
    }
    Some(Entry { id: id.to_string(), name: name?, program, args })
}

/// Splits an `Exec` line into words: spaces separate, double quotes keep them together,
/// and a backslash keeps the next character.
fn split_exec(line: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word: Option<String> = None;
    let mut quoted = false;
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                quoted = !quoted;
                word.get_or_insert_default();
            }
            '\\' => word.get_or_insert_default().extend(chars.next()),
            c if c.is_whitespace() && !quoted => words.extend(word.take()),
            c => word.get_or_insert_default().push(c),
        }
    }
    words.extend(word);
    words
}

/// `%u`, `%F` and the like, which stand for what is opened, and Flatpak's marks around them.
fn is_field_code(word: &str) -> bool {
    matches!(word, "@@" | "@@u") || (word.len() == 2 && word.starts_with('%'))
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Programs that run something else, whose own name says nothing.
fn is_interpreter(program: &str) -> bool {
    let base = program.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
    matches!(base, "python" | "java" | "node" | "electron" | "perl" | "ruby" | "gjs" | "gjs-console" | "mono" | "bash" | "sh" | "dash" | "zsh" | "wine" | "wine-preloader" | "wine64-preloader" | "wine64" | "flatpak" | "snap" | "bwrap")
}

fn processes(proc_dir: &Path, uid: u32) -> std::io::Result<Vec<Process>> {
    let mut out = Vec::new();
    for file in fs::read_dir(proc_dir)?.flatten() {
        if !file.file_name().to_str().is_some_and(|pid| pid.bytes().all(|b| b.is_ascii_digit())) {
            continue;
        }
        let dir = file.path();
        // Someone else's, or gone since the folder was listed.
        if fs::metadata(&dir).map(|meta| meta.uid() != uid).unwrap_or(true) {
            continue;
        }
        out.extend(read_process(&dir));
    }
    Ok(out)
}

fn read_process(dir: &Path) -> Option<Process> {
    let cmdline = fs::read(dir.join("cmdline")).ok()?;
    let argv: Vec<String> = cmdline
        .split(|b| *b == 0)
        .filter(|arg| !arg.is_empty())
        .map(|arg| String::from_utf8_lossy(arg).into_owned())
        .collect();
    // The kernel's own threads have no command line.
    let first = file_name(argv.first()?).to_string();
    let exe = fs::read_link(dir.join("exe")).ok().map(|path| {
        let path = path.to_string_lossy();
        // Updated or removed while it runs.
        file_name(path.strip_suffix(" (deleted)").unwrap_or(&path)).to_string()
    });
    let script = exe
        .as_deref()
        .or(Some(&first))
        .filter(|program| is_interpreter(program))
        .and_then(|_| argv.iter().skip(1).find(|arg| !arg.starts_with('-')))
        .map(|arg| file_name(arg).to_string());
    let scope = fs::read_to_string(dir.join("cgroup")).ok().and_then(|text| scope_app(&text));
    Some(Process { names: [Some(first), exe, script].into_iter().flatten().collect(), argv, scope })
}

/// The app a process was started as, from its control group. GNOME, KDE and Flatpak use
/// `app[-<launcher>]-<id>-<random>.scope` or `app[-<launcher>]-<id>@<random>.service`, and
/// Snap `snap.<package>.<app>….scope`.
fn scope_app(cgroup: &str) -> Option<String> {
    cgroup.lines().flat_map(|line| line.rsplit('/')).find_map(|unit| {
        if let Some(rest) = unit.strip_prefix("snap.") {
            let mut parts = rest.split(['.', '-']);
            return Some(format!("{}_{}", parts.next()?, parts.next()?));
        }
        let rest = unit.strip_prefix("app-")?;
        let name = match rest.strip_suffix(".scope") {
            Some(scope) => scope.rsplit_once('-')?.0,
            None => {
                let service = rest.strip_suffix(".service")?;
                service.split_once('@').map_or(service, |(name, _)| name)
            }
        };
        // A dash inside the id is written \x2d, so the last one ends the launcher's name.
        let id = name.rsplit_once('-').map_or(name, |(_, id)| id);
        Some(id.replace("\\x2d", "-"))
    })
}

fn belongs(process: &Process, entry: &Entry) -> bool {
    if process.scope.as_deref() == Some(entry.id.as_str()) {
        return true;
    }
    // A Steam game's entry starts Steam with its number, and Steam starts the game with it.
    if let Some(game) = entry.args.iter().find_map(|arg| arg.strip_prefix("steam://rungameid/")) {
        let wanted = format!("AppId={game}");
        return process.argv.iter().any(|arg| arg == "SteamLaunch") && process.argv.contains(&wanted);
    }
    // Other entries of one program (a web app in a browser, say) differ in what they pass.
    process.names.contains(&entry.program) && entry.args.iter().all(|arg| process.argv.contains(arg))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    /// A pretend computer: a menu, and processes as /proc shows them.
    struct Computer(PathBuf);

    impl Computer {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("raven-activity-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(root.join("proc/self")).unwrap();
            fs::create_dir_all(root.join("menu")).unwrap();
            Self(root)
        }

        fn entry(&self, id: &str, name: &str, exec: &str) -> &Self {
            self.file(id, &format!("[Desktop Entry]\nType=Application\nName={name}\nName[de]=Anders\nExec={exec}\n\n[Desktop Action new]\nName=New window\nExec=other\n"))
        }

        fn file(&self, id: &str, text: &str) -> &Self {
            fs::write(self.0.join("menu").join(format!("{id}.desktop")), text).unwrap();
            self
        }

        fn process(&self, pid: u32, exe: &str, argv: &[&str], cgroup: &str) -> &Self {
            let dir = self.0.join("proc").join(pid.to_string());
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("cmdline"), argv.iter().map(|arg| format!("{arg}\0")).collect::<String>()).unwrap();
            fs::write(dir.join("cgroup"), format!("0::{cgroup}\n")).unwrap();
            if !exe.is_empty() {
                symlink(exe, dir.join("exe")).unwrap();
            }
            self
        }

        fn open(&self) -> Vec<String> {
            let uid = fs::metadata(&self.0).unwrap().uid();
            let mut ids: Vec<String> = running_apps(&self.0.join("proc"), uid, &[self.0.join("menu")])
                .unwrap()
                .into_iter()
                .map(|app| format!("{}={}", app.id, app.name))
                .collect();
            ids.sort();
            ids
        }
    }

    impl Drop for Computer {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    const SESSION: &str = "/user.slice/user-1000.slice/session-2.scope";

    #[test]
    fn lists_menu_apps_that_run_and_nothing_else() {
        let pc = Computer::new();
        pc.entry("org.gimp.GIMP", "GIMP", "gimp-2.10 %U")
            .entry("org.inkscape.Inkscape", "Inkscape", "inkscape %F")
            .process(10, "/usr/bin/gimp-2.10", &["gimp-2.10", "/home/ava/secret.xcf"], SESSION)
            .process(11, "/usr/bin/dbus-broker", &["dbus-broker", "--scope", "user"], SESSION)
            .process(12, "/usr/libexec/goa-daemon", &["/usr/libexec/goa-daemon"], SESSION)
            .process(13, "", &[], "/");
        assert_eq!(pc.open(), ["org.gimp.GIMP=GIMP"]);
    }

    #[test]
    fn other_peoples_processes_do_not_count() {
        let pc = Computer::new();
        pc.entry("gimp", "GIMP", "gimp").process(10, "/usr/bin/gimp", &["gimp"], SESSION);
        let uid = fs::metadata(&pc.0).unwrap().uid();
        assert_eq!(running_apps(&pc.0.join("proc"), uid + 1, &[pc.0.join("menu")]).unwrap(), []);
    }

    #[test]
    fn hidden_entries_links_and_raven_are_left_out() {
        let pc = Computer::new();
        pc.file("helper", "[Desktop Entry]\nType=Application\nName=Helper\nExec=helper\nNoDisplay=true\n")
            .file("site", "[Desktop Entry]\nType=Link\nName=Site\nExec=helper\n")
            .file("broken", "[Desktop Entry]\nType=Application\nName=Broken\n")
            .entry("Raven", "Raven", "raven-desktop")
            .process(10, "/usr/bin/helper", &["helper"], SESSION)
            .process(11, "/usr/bin/raven-desktop", &["raven-desktop"], SESSION);
        assert_eq!(pc.open(), [""; 0]);
    }

    #[test]
    fn an_interpreter_is_not_the_app_it_runs() {
        let pc = Computer::new();
        pc.entry("org.gnome.Music", "Music", "gnome-music %U")
            .entry("blocks", "Blocks", "java -jar /opt/blocks/blocks.jar")
            .entry("mines", "Mines", "java -jar /opt/mines/mines.jar")
            .entry("console", "Python", "python3")
            .process(10, "/usr/bin/python3.12", &["/usr/bin/python3", "/usr/bin/gnome-music"], SESSION)
            .process(11, "/usr/lib/jvm/bin/java", &["java", "-jar", "/opt/blocks/blocks.jar"], SESSION);
        assert_eq!(pc.open(), ["blocks=Blocks", "org.gnome.Music=Music"]);
    }

    #[test]
    fn a_browser_is_not_its_web_apps() {
        let pc = Computer::new();
        pc.entry("chromium", "Chromium", "/usr/bin/chromium %U")
            .entry("chrome-abc-Default", "Mail", "/usr/bin/chromium --profile-directory=Default --app-id=abc")
            .process(10, "/usr/lib/chromium/chromium", &["/usr/lib/chromium/chromium"], SESSION);
        assert_eq!(pc.open(), ["chromium=Chromium"]);
        pc.process(11, "/usr/lib/chromium/chromium", &["chromium", "--profile-directory=Default", "--app-id=abc"], SESSION);
        assert_eq!(pc.open(), ["chrome-abc-Default=Mail", "chromium=Chromium"]);
    }

    #[test]
    fn a_steam_game_shows_only_while_it_runs() {
        let pc = Computer::new();
        pc.entry("steam", "Steam", "/usr/bin/steam %U")
            .entry("Hollow Knight", "Hollow Knight", "steam steam://rungameid/367520")
            .entry("Celeste", "Celeste", "steam steam://rungameid/504230")
            .process(10, "/home/ava/.steam/ubuntu12_32/steam", &["/home/ava/.steam/ubuntu12_32/steam"], SESSION);
        assert_eq!(pc.open(), ["steam=Steam"]);
        pc.process(11, "/home/ava/.steam/ubuntu12_32/reaper", &["reaper", "SteamLaunch", "AppId=367520", "--", "proton", "game.exe"], SESSION);
        assert_eq!(pc.open(), ["Hollow Knight=Hollow Knight", "steam=Steam"]);
    }

    #[test]
    fn the_desktops_own_name_for_it_is_enough() {
        let pc = Computer::new();
        pc.entry("org.blender.Blender", "Blender", "/usr/bin/flatpak run --command=blender org.blender.Blender @@ %f @@")
            .entry("my-editor", "Editor", "start-editor")
            .entry("org.kde.kate", "Kate", "other-kate")
            .entry("firefox_firefox", "Firefox", "/snap/bin/other-firefox")
            .process(10, "/app/blender/blender", &["blender"], "/user.slice/app.slice/app-flatpak-org.blender.Blender-2211.scope")
            .process(11, "/opt/editor/bin", &["bin"], "/user.slice/app.slice/app-gnome-my\\x2deditor-99.scope")
            .process(12, "/usr/bin/kate-bin", &["kate-bin"], "/user.slice/app.slice/app-org.kde.kate@1f2e.service")
            .process(13, "/snap/firefox/1/ff", &["ff"], "/user.slice/snap.firefox.firefox-0a1b.scope");
        assert_eq!(pc.open(), ["firefox_firefox=Firefox", "my-editor=Editor", "org.blender.Blender=Blender", "org.kde.kate=Kate"]);
    }

    #[test]
    fn renaming_itself_or_being_updated_changes_nothing() {
        let pc = Computer::new();
        pc.entry("tool", "Tool", "env GDK_BACKEND=x11 \"/opt/My Tools/tool\" %U")
            .process(10, "/opt/My Tools/tool (deleted)", &["Main Thread"], SESSION);
        assert_eq!(pc.open(), ["tool=Tool"]);
    }

    #[test]
    fn a_menu_that_changes_is_read_again_and_the_first_folder_decides() {
        let pc = Computer::new();
        pc.process(10, "/usr/bin/gimp", &["gimp"], SESSION);
        assert_eq!(pc.open(), [""; 0]);
        std::thread::sleep(std::time::Duration::from_millis(20));
        pc.entry("gimp", "GIMP", "gimp");
        assert_eq!(pc.open(), ["gimp=GIMP"]);
        let own = pc.0.join("own");
        fs::create_dir_all(&own).unwrap();
        fs::write(own.join("gimp.desktop"), "[Desktop Entry]\nHidden=true\n").unwrap();
        assert_eq!(read_entries(&[own, pc.0.join("menu")]), []);
    }

    #[test]
    fn looks_in_the_persons_folders_first() {
        let dirs = entry_dirs(|name| match name {
            "HOME" => Some("/home/ava".into()),
            "XDG_DATA_DIRS" => Some("/usr/share:/var/lib/flatpak/exports/share".into()),
            _ => None,
        });
        let dirs: Vec<_> = dirs.iter().map(|dir| dir.to_str().unwrap()).collect();
        assert_eq!(
            dirs,
            [
                "/home/ava/.local/share/applications",
                "/usr/share/applications",
                "/var/lib/flatpak/exports/share/applications",
                "/home/ava/.local/share/flatpak/exports/share/applications",
                "/var/lib/snapd/desktop/applications",
            ]
        );
    }
}
