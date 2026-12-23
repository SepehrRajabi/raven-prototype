use super::types::*;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

pub fn account_key(account: &Account) -> String {
    hex(&Sha256::new()
        .chain_update(account.server.as_bytes())
        .chain_update([0])
        .chain_update(account.user_id.as_bytes())
        .finalize())
}

pub fn account_dir(root: &Path, account: &Account) -> PathBuf {
    root.join("transfers").join(account_key(account))
}

pub fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_reader(File::open(path).ok()?).ok()
}

pub fn write_json(path: &Path, value: &impl serde::Serialize) -> Result<()> {
    let folder = path.parent().ok_or_else(|| error("invalid"))?;
    fs::create_dir_all(folder)?;
    let mut temp = tempfile::NamedTempFile::new_in(folder)?;
    serde_json::to_writer(&mut temp, value).map_err(|e| {
        e.io_error_kind()
            .map_or_else(|| error("io"), |kind| io::Error::from(kind).into())
    })?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|e| e.error)?;
    Ok(())
}

pub fn remove(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => Ok(other?),
    }
}

pub async fn open_local(path: &Path, write: bool) -> Result<tokio::fs::File> {
    let path = path.to_owned();
    let file = tokio::task::spawn_blocking(move || {
        let mut options = OpenOptions::new();
        options.read(!write).write(write);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
            options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
        }
        let file = options.open(path)?;
        if !file.metadata()?.is_file() {
            return Err(error("denied"));
        }
        Ok(file)
    })
    .await
    .map_err(|_| error("io"))??;
    Ok(tokio::fs::File::from_std(file))
}

pub fn remove_stage(path: &Path) -> Result<()> {
    remove(path)?;
    if let Some(folder) = path.parent() {
        let _ = fs::remove_dir(folder);
    }
    Ok(())
}

pub fn stamp(path: &Path) -> Result<Stamp> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() {
        return Err(error("denied"));
    }
    Ok(Stamp {
        size: meta.len(),
        modified: meta.modified()?,
    })
}

pub fn modified_ms(stamp: &Stamp) -> u64 {
    stamp
        .modified
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn unchanged(path: &Path, expected: Option<&Stamp>) -> Result<()> {
    let actual = stamp(path)?;
    if Some(&actual) != expected {
        return Err(error("changed"));
    }
    Ok(())
}

pub fn inspect(path: PathBuf) -> Result<PickedFile> {
    let stamp = stamp(&path)?;
    File::open(&path)?;
    let name = clean_name(
        &path
            .file_name()
            .ok_or_else(|| error("invalid"))?
            .to_string_lossy(),
    );
    let ext = Path::new(&name)
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("");
    let content_type = match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "heic" => "image/heic",
        "svg" => "image/svg+xml",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "txt" => "text/plain",
        _ => "application/octet-stream",
    };
    Ok(PickedFile {
        path,
        name,
        size: stamp.size,
        modified_ms: modified_ms(&stamp),
        content_type: content_type.into(),
    })
}

pub fn clean_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .filter(|&c| {
            !c.is_control()
                && !matches!(c,
            '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' |
            '\u{2066}'..='\u{206f}' | '<' | '>' | ':' | '"' | '|' | '?' | '*')
        })
        .collect();
    let name = cleaned.trim_matches(|c| c == ' ' || c == '.');
    let (stem, ext) = split_name(name);
    // Keep the real extension when shortening, including for the open check.
    let mut name = truncate(stem, 190 - ext.len().min(48)).to_owned();
    if ext.len() <= 48 {
        name.push_str(ext);
    }
    let reserved = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        reserved.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        reserved.strip_prefix(prefix).is_some_and(|suffix| {
            matches!(
                suffix,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    }) {
        name.insert(0, '_');
    }
    if name.is_empty() {
        "file".into()
    } else {
        name
    }
}

fn truncate(s: &str, limit: usize) -> &str {
    &s[..s.floor_char_boundary(limit.min(s.len()))]
}

fn split_name(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(index) if index > 0 => name.split_at(index),
        _ => (name, ""),
    }
}

pub fn can_open(name: &str) -> bool {
    let name = clean_name(name);
    let (_, ext) = split_name(&name);
    !matches!(
        ext.to_ascii_lowercase().as_str(),
        "" | ".exe"
            | ".com"
            | ".bat"
            | ".cmd"
            | ".ps1"
            | ".ps2"
            | ".psm1"
            | ".psd1"
            | ".sh"
            | ".bash"
            | ".zsh"
            | ".fish"
            | ".ksh"
            | ".csh"
            | ".command"
            | ".run"
            | ".scr"
            | ".pif"
            | ".cpl"
            | ".dll"
            | ".sys"
            | ".drv"
            | ".ocx"
            | ".scf"
            | ".lnk"
            | ".url"
            | ".website"
            | ".webloc"
            | ".desktop"
            | ".alias"
            | ".inetloc"
            | ".local"
            | ".msi"
            | ".msp"
            | ".mst"
            | ".appinstaller"
            | ".msix"
            | ".msixbundle"
            | ".appx"
            | ".appxbundle"
            | ".app"
            | ".pkg"
            | ".mpkg"
            | ".dmg"
            | ".deb"
            | ".rpm"
            | ".appimage"
            | ".apk"
            | ".jar"
            | ".jnlp"
            | ".class"
            | ".vb"
            | ".vbe"
            | ".vbs"
            | ".js"
            | ".mjs"
            | ".cjs"
            | ".jse"
            | ".wsf"
            | ".wsh"
            | ".wsc"
            | ".sct"
            | ".hta"
            | ".reg"
            | ".inf"
            | ".chm"
            | ".msc"
            | ".py"
            | ".pyw"
            | ".pyc"
            | ".rb"
            | ".pl"
            | ".php"
            | ".perl"
            | ".lua"
            | ".tcl"
            | ".doc"
            | ".dot"
            | ".docm"
            | ".dotm"
            | ".xls"
            | ".xlt"
            | ".xlm"
            | ".xla"
            | ".xlsm"
            | ".xltm"
            | ".xlsb"
            | ".xlam"
            | ".xll"
            | ".ppt"
            | ".pps"
            | ".pot"
            | ".pptm"
            | ".potm"
            | ".ppam"
            | ".ppsm"
            | ".sldm"
            | ".mdb"
            | ".accdb"
            | ".accde"
            | ".pub"
            | ".xlshtml"
            | ".slk"
            | ".iqy"
            | ".application"
            | ".settingcontent-ms"
            | ".gadget"
    )
}

pub fn sibling(target: &Path, index: u32) -> PathBuf {
    if index == 0 {
        return target.to_owned();
    }
    let name = target.file_name().unwrap_or_default().to_string_lossy();
    let (stem, ext) = split_name(&name);
    target.with_file_name(format!("{stem} ({index}){ext}"))
}

fn part_path(target: &Path) -> PathBuf {
    let mut part = target.as_os_str().to_owned();
    part.push(".part");
    part.into()
}

pub fn create_part(target: &Path, size: u64) -> Result<PathBuf> {
    let folder = target.parent().ok_or_else(|| error("denied"))?;
    check_space(folder, size)?;
    for index in 0..10_000 {
        let candidate = sibling(target, index);
        let part = part_path(&candidate);
        if fs::symlink_metadata(&candidate).is_ok() {
            continue;
        }
        match OpenOptions::new().write(true).create_new(true).open(&part) {
            Ok(_) => return Ok(part),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    Err(error("io"))
}

pub fn check_space(folder: &Path, size: u64) -> Result<()> {
    if fs2::available_space(folder)? < size {
        return Err(error("disk-full"));
    }
    Ok(())
}

#[cfg(windows)]
pub fn rename_new(source: &Path, dest: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::PCWSTR,
        Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS},
    };
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    unsafe {
        MoveFileExW(
            PCWSTR(wide(source).as_ptr()),
            PCWSTR(wide(dest).as_ptr()),
            MOVE_FILE_FLAGS(0),
        )
    }
    .map_err(|error| {
        let code = error.code().0 as u32;
        if code >> 16 == 0x8007 {
            io::Error::from_raw_os_error((code & 0xffff) as i32)
        } else {
            io::Error::other(error)
        }
    })
}

#[cfg(target_os = "linux")]
pub fn rename_new(source_path: &Path, dest_path: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let source = CString::new(source_path.as_os_str().as_bytes())?;
    let dest = CString::new(dest_path.as_os_str().as_bytes())?;
    let result = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            source.as_ptr(),
            libc::AT_FDCWD,
            dest.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result == 0 {
        return Ok(());
    }
    match io::Error::last_os_error() {
        // Some network and removable drives cannot refuse to replace by themselves.
        err if matches!(err.raw_os_error(), Some(libc::EINVAL | libc::ENOSYS)) => {
            if fs::symlink_metadata(dest_path).is_ok() {
                return Err(io::ErrorKind::AlreadyExists.into());
            }
            fs::rename(source_path, dest_path)
        }
        err => Err(err),
    }
}

#[cfg(target_os = "macos")]
pub fn rename_new(source: &Path, dest: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let source = CString::new(source.as_os_str().as_bytes())?;
    let dest = CString::new(dest.as_os_str().as_bytes())?;
    let result = unsafe { libc::renamex_np(source.as_ptr(), dest.as_ptr(), libc::RENAME_EXCL) };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(windows)]
pub fn mark_download(path: &Path) -> io::Result<()> {
    let mut ads = path.as_os_str().to_owned();
    ads.push(":Zone.Identifier");
    fs::write(PathBuf::from(ads), b"[ZoneTransfer]\r\nZoneId=3\r\n")
}

#[cfg(target_os = "macos")]
pub fn mark_download(path: &Path) -> io::Result<()> {
    let seconds = UNIX_EPOCH.elapsed().unwrap_or_default().as_secs();
    xattr::set(
        path,
        "com.apple.quarantine",
        format!("0081;{seconds:x};Raven;").as_bytes(),
    )
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn mark_download(_: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(windows)]
pub fn clipboard_paths() -> Vec<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows::Win32::{
        Foundation::{HANDLE, HWND},
        System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard},
        UI::Shell::{DragQueryFileW, HDROP},
    };
    struct Close;
    impl Drop for Close {
        fn drop(&mut self) {
            let _ = unsafe { CloseClipboard() };
        }
    }

    const CF_HDROP: u32 = 15;
    unsafe {
        if OpenClipboard(HWND::default()).is_err() {
            return Vec::new();
        }
        let _close = Close;
        let Ok(HANDLE(handle)) = GetClipboardData(CF_HDROP) else {
            return Vec::new();
        };
        let drop = HDROP(handle);
        let count = DragQueryFileW(drop, u32::MAX, None);
        (0..count.min(512))
            .filter_map(|index| {
                let len = DragQueryFileW(drop, index, None);
                let mut wide = vec![0; len as usize + 1];
                let read = DragQueryFileW(drop, index, Some(&mut wide));
                (read != 0).then(|| std::ffi::OsString::from_wide(&wide[..read as usize]).into())
            })
            .collect()
    }
}

#[cfg(not(windows))]
pub fn clipboard_paths() -> Vec<PathBuf> {
    Vec::new()
}
