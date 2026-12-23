pub(crate) mod disk;
mod grants;
mod manager;
pub(crate) mod net;
mod priority;
pub(crate) mod types;
mod worker;

#[cfg(test)]
mod tests;

use grants::Grants;
use manager::Transfers;
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Manager, State, WebviewWindow,
};
use tauri_plugin_dialog::DialogExt;
use types::*;

type Engine<'a> = State<'a, Arc<Transfers>>;

pub fn initialize(app: &AppHandle) -> tauri::Result<()> {
    let engine = Transfers::new(app.path().app_data_dir()?, Some(app.clone()));
    app.manage(Arc::clone(&engine));
    let startup = Arc::clone(&engine);
    tauri::async_runtime::spawn(async move {
        let _command = startup.commands.lock().await;
        let grants = Grants::load(&startup.root);
        let _ = grants.sweep(&startup.root, &startup.saved_stages());
        if startup.root.join("picked-files.json").is_file() {
            let _ = grants.save(&startup.root);
        }
    });
    tauri::async_runtime::spawn(Arc::clone(&engine.priority).monitor(app.clone()));
    Ok(())
}

#[tauri::command]
pub async fn transfer_connect(
    app: AppHandle,
    engine: Engine<'_>,
    account: Account,
    token: String,
) -> Result<Vec<Transfer>> {
    let account = net::canonical_account(account)?;
    let api = net::Api::new(account, token, app.package_info().version.to_string())?;
    engine.inner().connect(api).await
}

#[tauri::command]
pub async fn transfer_disconnect(engine: Engine<'_>, account: Account, forget: bool) -> Result<()> {
    engine
        .disconnect(net::canonical_account(account)?, forget)
        .await
}

#[tauri::command]
pub fn transfer_list(engine: Engine<'_>, account: Account) -> Result<Vec<Transfer>> {
    Ok(engine.list(&net::canonical_account(account)?))
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| error("io"))?
}

fn inspect_paths(engine: &Transfers, paths: Vec<PathBuf>, native: bool) -> Result<Vec<PickedFile>> {
    let mut grants = Grants::load(&engine.root);
    let files: Vec<_> = paths
        .into_iter()
        .filter_map(|path| {
            if !path.is_absolute() {
                return None;
            }
            let staged = grants::is_staged(&engine.root, &path);
            if !native && (staged || !crate::picked_paths::is_granted(&path)) {
                // Not chosen just now, but still allowed from before: pasted, or picked
                // before a restart. Only looked at, so a changed file is not let in.
                return grants.knows(&path).then(|| disk::inspect(path).ok())?;
            }
            if is_within(&path, &grants::stage_dir(&engine.root)).ok()? {
                return None;
            }
            let file = disk::inspect(path).ok()?;
            grants.remember(&file, false).ok()?;
            Some(file)
        })
        .collect();
    if !files.is_empty() {
        grants.save(&engine.root)?;
        if native {
            for file in &files {
                crate::picked_paths::grant(&file.path);
            }
        }
    }
    Ok(files)
}

#[tauri::command]
pub async fn transfer_pick_files(
    window: WebviewWindow,
    engine: Engine<'_>,
) -> Result<Vec<PickedFile>> {
    let picker = window.dialog().file().set_parent(&window);
    let paths = blocking(move || {
        Ok(picker
            .blocking_pick_files()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|path| path.into_path().ok())
            .collect())
    })
    .await?;
    let _command = engine.commands.lock().await;
    let engine = Arc::clone(engine.inner());
    blocking(move || inspect_paths(&engine, paths, true)).await
}

#[tauri::command]
pub async fn transfer_inspect_paths(
    engine: Engine<'_>,
    paths: Vec<PathBuf>,
) -> Result<Vec<PickedFile>> {
    let _command = engine.commands.lock().await;
    let engine = Arc::clone(engine.inner());
    blocking(move || inspect_paths(&engine, paths, false)).await
}

#[tauri::command]
pub async fn transfer_clipboard_files(engine: Engine<'_>) -> Result<Vec<PickedFile>> {
    let _command = engine.commands.lock().await;
    let engine = Arc::clone(engine.inner());
    blocking(move || inspect_paths(&engine, disk::clipboard_paths(), true)).await
}

#[tauri::command]
pub async fn transfer_discard(engine: Engine<'_>, path: PathBuf) -> Result<()> {
    let _command = engine.commands.lock().await;
    crate::picked_paths::revoke(&path);
    let mut grants = Grants::load(&engine.root);
    if let Some(staged) = grants.forget(&path) {
        grants.save(&engine.root)?;
        if staged
            && grants::is_staged(&engine.root, &path)
            && !engine.saved_stages().contains(&path)
        {
            disk::remove_stage(&path)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn transfer_stage(engine: Engine<'_>, request: Request<'_>) -> Result<PickedFile> {
    #[derive(Deserialize)]
    struct Metadata {
        name: String,
    }
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(error("invalid"));
    };
    if bytes.is_empty() || bytes.len() > 64 * 1024 * 1024 {
        return Err(error("invalid"));
    }
    let header = request
        .headers()
        .get("X-Raven-File")
        .ok_or_else(|| error("invalid"))?;
    let meta: Metadata = serde_json::from_slice(header.as_bytes()).map_err(|_| error("invalid"))?;
    let _command = engine.commands.lock().await;
    let folder = grants::new_stage_folder(&engine.root)?;
    let path = folder.join(disk::clean_name(&meta.name));
    if let Err(err) = tokio::fs::write(&path, bytes).await {
        let _ = tokio::fs::remove_file(&path).await;
        let _ = tokio::fs::remove_dir(&folder).await;
        return Err(err.into());
    }
    let mut grants = Grants::load(&engine.root);
    let result = disk::inspect(path.clone()).and_then(|file| {
        grants.remember(&file, true)?;
        grants.save(&engine.root)?;
        crate::picked_paths::grant(&file.path);
        Ok(file)
    });
    if result.is_err() {
        let _ = disk::remove_stage(&path);
    }
    result
}

fn validate_ids(conversation: &str, attachment: &str) -> Result<()> {
    if !valid_id(conversation) || !valid_id(attachment) {
        return Err(error("invalid"));
    }
    Ok(())
}

#[tauri::command]
pub async fn transfer_upload(
    engine: Engine<'_>,
    account: Account,
    conversation_id: String,
    attachment_id: String,
    name: String,
    file: PickedFile,
    chunk_size: u64,
) -> Result<Transfer> {
    let account = net::canonical_account(account)?;
    let _command = engine.commands.lock().await;
    engine.require(&account)?;
    if let Some(view) = engine.existing(&account, &attachment_id) {
        return Ok(view);
    }
    validate_ids(&conversation_id, &attachment_id)?;
    let mut grants = Grants::load(&engine.root);
    let (stamp, staged) = grants.source(&file)?;
    if (staged && !grants::is_staged(&engine.root, &file.path))
        || is_within(&file.path, &engine.root.join("transfers"))?
    {
        return Err(error("denied"));
    }
    chunk_count(file.size, chunk_size)?;
    let view = Transfer::new(
        Kind::Upload,
        conversation_id,
        attachment_id,
        disk::clean_name(&name),
        file.size,
    );
    let path = file.path;
    let transfer = engine.inner().add(
        &account,
        Record {
            view,
            local: path.clone(),
            stamp: Some(stamp),
            staged,
            hashes: Vec::new(),
            chunk_size,
            destination: None,
        },
    )?;
    if staged {
        // The account record owns the file once add has saved it. One that was picked may
        // be waiting in another conversation too, so its permission is left to run out.
        crate::picked_paths::revoke(&path);
        grants.forget(&path);
        let _ = grants.save(&engine.root);
    }
    Ok(transfer)
}

fn is_within(path: &Path, root: &Path) -> Result<bool> {
    let path = path.canonicalize()?;
    match root.canonicalize() {
        Ok(root) => Ok(path.starts_with(root)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err.into()),
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    folder: PathBuf,
    ask_each_time: bool,
}

fn settings_file(engine: &Transfers) -> PathBuf {
    engine.root.join("transfer-settings.json")
}

fn settings(app: &AppHandle, engine: &Transfers) -> Result<Settings> {
    Ok(
        disk::read_json(&settings_file(engine)).unwrap_or_else(|| Settings {
            folder: app
                .path()
                .download_dir()
                .unwrap_or_else(|_| engine.root.join("Downloads")),
            ask_each_time: false,
        }),
    )
}

#[tauri::command]
pub fn transfer_settings_get(app: AppHandle, engine: Engine<'_>) -> Result<Settings> {
    settings(&app, &engine)
}

#[tauri::command]
pub async fn transfer_settings_set(
    app: AppHandle,
    engine: Engine<'_>,
    ask_each_time: bool,
) -> Result<Settings> {
    let _command = engine.commands.lock().await;
    let mut settings = settings(&app, &engine)?;
    settings.ask_each_time = ask_each_time;
    disk::write_json(&settings_file(&engine), &settings)?;
    Ok(settings)
}

#[tauri::command]
pub async fn transfer_pick_folder(
    window: WebviewWindow,
    engine: Engine<'_>,
) -> Result<Option<Settings>> {
    let app = window.app_handle();
    let picker = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_directory(settings(app, &engine)?.folder);
    let folder = blocking(move || {
        Ok(picker
            .blocking_pick_folder()
            .and_then(|path| path.into_path().ok()))
    })
    .await?;
    let Some(folder) = folder else {
        return Ok(None);
    };
    let _command = engine.commands.lock().await;
    let mut settings = settings(app, &engine)?;
    settings.folder = folder;
    disk::write_json(&settings_file(&engine), &settings)?;
    Ok(Some(settings))
}

#[tauri::command]
pub async fn transfer_download(
    window: WebviewWindow,
    engine: Engine<'_>,
    account: Account,
    conversation_id: String,
    attachment_id: String,
    name: String,
    size: u64,
    chunk_size: u64,
) -> Result<Option<Transfer>> {
    let account = net::canonical_account(account)?;
    engine.require(&account)?;
    validate_ids(&conversation_id, &attachment_id)?;
    let view = Transfer::new(
        Kind::Download,
        conversation_id,
        attachment_id,
        disk::clean_name(&name),
        size,
    );
    if let Some(view) = engine.existing(&account, &view.id) {
        return Ok(Some(view));
    }
    chunk_count(size, chunk_size)?;
    let settings = settings(window.app_handle(), &engine)?;
    let target = if settings.ask_each_time {
        let picker = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_directory(&settings.folder)
            .set_file_name(&view.name);
        let target = blocking(move || {
            Ok(picker
                .blocking_save_file()
                .and_then(|path| path.into_path().ok()))
        })
        .await?;
        let Some(target) = target else {
            return Ok(None);
        };
        target
    } else {
        settings.folder.join(&view.name)
    };
    let _command = engine.commands.lock().await;
    engine.require(&account)?;
    if let Some(view) = engine.existing(&account, &view.id) {
        return Ok(Some(view));
    }
    let default_folder = window
        .app_handle()
        .path()
        .download_dir()
        .unwrap_or_else(|_| engine.root.join("Downloads"));
    if !settings.ask_each_time && target.parent() == Some(default_folder.as_path()) {
        std::fs::create_dir_all(&default_folder)?;
    }
    let part = disk::create_part(&target, size)?;
    let record = Record {
        view,
        local: part.clone(),
        stamp: None,
        staged: false,
        hashes: Vec::new(),
        chunk_size,
        destination: Some(target),
    };
    match engine.inner().add(&account, record) {
        Ok(view) => Ok(Some(view)),
        Err(err) => {
            let _ = disk::remove(&part);
            Err(err)
        }
    }
}

#[tauri::command]
pub async fn transfer_pause(engine: Engine<'_>, id: String) -> Result<Transfer> {
    engine.inner().set_paused(id, true).await
}

#[tauri::command]
pub async fn transfer_resume(engine: Engine<'_>, id: String) -> Result<Transfer> {
    engine.inner().set_paused(id, false).await
}

#[tauri::command]
pub async fn transfer_cancel(engine: Engine<'_>, id: String) -> Result<()> {
    engine.inner().cancel(id).await
}

#[tauri::command]
pub async fn transfer_show(app: AppHandle, engine: Engine<'_>, id: String) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;
    let path = engine.saved_file(&id, false)?;
    blocking(move || {
        app.opener()
            .reveal_item_in_dir(path)
            .map_err(|_| error("io"))
    })
    .await
}

#[tauri::command]
pub async fn transfer_open(app: AppHandle, engine: Engine<'_>, id: String) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;
    let path = engine.saved_file(&id, true)?;
    blocking(move || {
        app.opener()
            .open_path(path.to_string_lossy(), None::<&str>)
            .map_err(|_| error("io"))
    })
    .await
}

#[tauri::command]
pub fn transfer_can_open(name: String) -> bool {
    disk::can_open(&name)
}
