//! Streams the prepared account archive straight to the location chosen in the picker.

use crate::transfers::{
    disk,
    net::{self, Api, Failure},
    types::{error, Account, Result, TransferError},
};
use reqwest::{header, Method, Response, StatusCode};
use std::time::Duration;
use tauri::{Emitter, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

#[tauri::command]
pub async fn account_export_download(
    window: WebviewWindow,
    account: Account,
    token: String,
) -> Result<Option<String>> {
    let account = net::canonical_account(account)?;
    let api = Api::new(
        account,
        token,
        window.app_handle().package_info().version.to_string(),
    )?;
    let stop = CancellationToken::new();
    api.verify(&stop).await.map_err(export_error)?;
    let request = api.request(Method::GET, "/v1/account/export");
    let mut response = tokio::time::timeout(Duration::from_secs(30), request.send())
        .await
        .map_err(|_| error("network"))?
        .map_err(|_| error("network"))?;
    if !response.status().is_success() {
        return Err(server_error(&api, response, &stop).await);
    }

    let mut picker = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_file_name(suggested_name(response.headers()))
        .add_filter("Zip archive", &["zip"]);
    if let Ok(downloads) = window.app_handle().path().download_dir() {
        picker = picker.set_directory(downloads);
    }
    let selected = tauri::async_runtime::spawn_blocking(move || picker.blocking_save_file())
        .await
        .map_err(|_| error("io"))?;
    let Some(selected) = selected else {
        return Ok(None);
    };
    let path = selected.into_path().map_err(|_| error("denied"))?;
    let parent = path.parent().ok_or_else(|| error("denied"))?;

    let temp = tempfile::NamedTempFile::new_in(parent)?;
    let mut output = tokio::fs::File::from_std(temp.reopen()?);
    let mut received_bytes = 0_u64;
    let mut last_event = tokio::time::Instant::now() - Duration::from_secs(1);
    while let Some(block) = net::response_block(&mut response, &stop, Duration::from_secs(30))
        .await
        .map_err(export_error)?
    {
        output.write_all(block.as_ref()).await?;
        received_bytes += block.as_ref().len() as u64;
        if last_event.elapsed() >= Duration::from_millis(250) {
            let _ = window.emit(
                "account-export:progress",
                serde_json::json!({ "receivedBytes": received_bytes }),
            );
            last_event = tokio::time::Instant::now();
        }
    }
    output.sync_all().await?;
    drop(output);
    temp.persist(&path).map_err(|err| err.error)?;
    let _ = window.emit(
        "account-export:progress",
        serde_json::json!({ "receivedBytes": received_bytes }),
    );
    Ok(Some(path.to_string_lossy().into_owned()))
}

fn suggested_name(headers: &header::HeaderMap) -> String {
    let Some(name) = headers
        .get(header::CONTENT_DISPOSITION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            // Raven's export endpoint uses a quoted filename parameter.
            value
                .split(';')
                .skip(1)
                .find_map(|param| {
                    let (key, value) = param.trim().split_once('=')?;
                    key.eq_ignore_ascii_case("filename")
                        .then(|| value.trim().trim_matches('"'))
                })
                .filter(|name| !name.is_empty())
        })
    else {
        return "raven-data.zip".into();
    };
    let mut name = disk::clean_name(name);
    if !name.to_ascii_lowercase().ends_with(".zip") {
        name.push_str(".zip");
    }
    name
}

async fn server_error(api: &Api, response: Response, stop: &CancellationToken) -> TransferError {
    #[derive(serde::Deserialize)]
    struct ErrorBody {
        error: String,
    }

    let mut failure = match response.status() {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => error("denied"),
        StatusCode::NOT_FOUND => error("gone"),
        _ => error("network"),
    };
    if response.status() == StatusCode::TOO_MANY_REQUESTS {
        if let Some(delay) = net::retry_after_time(response.headers()) {
            failure.code = "wait".into();
            failure.retry_after_seconds = Some(delay.as_secs());
        }
    }
    let text = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("text/plain"));
    if let Ok(body) = net::read_limited(response, stop, 8192).await {
        let message = serde_json::from_slice::<ErrorBody>(&body)
            .ok()
            .map(|value| value.error)
            .or_else(|| text.then(|| String::from_utf8_lossy(&body).into_owned()));
        if let Some(message) =
            message.filter(|message| !message.trim().is_empty() && api.safe_error_message(message))
        {
            failure.message = message;
        }
    }
    failure
}

fn export_error(failure: Failure) -> TransferError {
    match failure {
        Failure::Fatal(err) => err,
        _ => error("network"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggested_zip_uses_only_a_safe_filename() {
        let mut headers = header::HeaderMap::new();
        assert_eq!(suggested_name(&headers), "raven-data.zip");
        headers.insert(
            header::CONTENT_DISPOSITION,
            r#"attachment; filename="raven-alice-2026-12-23.zip""#
                .parse()
                .unwrap(),
        );
        assert_eq!(suggested_name(&headers), "raven-alice-2026-12-23.zip");
        headers.insert(
            header::CONTENT_DISPOSITION,
            r#"attachment; filename="../CON""#.parse().unwrap(),
        );
        assert_eq!(suggested_name(&headers), "_CON.zip");
    }
}
