use crate::{Runtime, err, input, playable, scene};
use rfd::AsyncFileDialog;
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};
use tauri::{
    AppHandle, State, WebviewWindow,
    ipc::{InvokeBody, Request},
};
use uuid::Uuid;

const MAX_CHUNK: usize = 2 * 1024 * 1024;
const MAX_FILE: u64 = 32 * 1024 * 1024 * 1024;

pub struct Transfer {
    path: PathBuf,
    file: File,
    source_size: Option<u64>,
    expected_size: Option<u64>,
}

fn remove(transfer: Transfer) {
    let Transfer { path, file, .. } = transfer;
    drop(file);
    let _ = fs::remove_file(&path);
    let _ = path.parent().map(fs::remove_dir);
}

pub fn begin(state: &Runtime, value: &Value) -> Result<Value, String> {
    let id = Uuid::new_v4();
    let name = input(value, "name").trim();
    if name.is_empty()
        || name
            .chars()
            .any(|ch| ch.is_control() || "/\\:*?\"<>|".contains(ch))
        || name.ends_with('.')
        || scene::media_kind(name).is_none()
    {
        return Err("This file type could not be imported.".into());
    }
    let source = input(value, "source");
    let source_size = if source.is_empty() {
        None
    } else {
        let source = Path::new(source);
        if !state.allowed.lock().map_err(err)?.contains(source)
            || scene::media_kind(&source.to_string_lossy()) != Some("video")
            || scene::media_kind(name) != Some("video")
        {
            return Err("Choose a local video from the board first.".into());
        }
        Some(source.metadata().map_err(err)?.len())
    };
    let expected_size = value["size"].as_u64();
    if expected_size.is_some_and(|size| size > MAX_FILE) {
        return Err("Dropped files must be smaller than 32 GB.".into());
    }
    let folder = state.package_cache.join(id.to_string());
    fs::create_dir(&folder).map_err(err)?;
    let path = folder.join(name);
    let file = match File::create_new(&path) {
        Ok(file) => file,
        Err(error) => {
            let _ = fs::remove_dir(folder);
            return Err(err(error));
        }
    };
    state.transfers.lock().map_err(err)?.insert(
        id,
        Transfer {
            path,
            file,
            source_size,
            expected_size,
        },
    );
    Ok(json!(id))
}

#[tauri::command]
pub fn write_media_chunk(
    window: WebviewWindow,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Unavailable outside the Frame canvas.".into());
    }
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .ok_or("Invalid transfer header.")
    };
    let id = Uuid::parse_str(header("x-frame-transfer")?).map_err(err)?;
    let position = header("x-frame-position")?.parse::<u64>().map_err(err)?;
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Expected binary media data.".into());
    };
    let mut transfers = state.transfers.lock().map_err(err)?;
    let transfer = transfers.get_mut(&id).ok_or("This transfer has ended.")?;
    let limit = transfer.expected_size.unwrap_or(MAX_FILE);
    if data.len() > MAX_CHUNK
        || position
            .checked_add(data.len() as u64)
            .is_none_or(|end| end > limit)
    {
        return Err("The file exceeded the transfer limit.".into());
    }
    transfer.file.seek(SeekFrom::Start(position)).map_err(err)?;
    transfer.file.write_all(data).map_err(err)
}

fn take(state: &Runtime, value: &Value) -> Result<Option<Transfer>, String> {
    let id = Uuid::parse_str(input(value, "id")).map_err(err)?;
    Ok(state.transfers.lock().map_err(err)?.remove(&id))
}

pub fn cancel(state: &Runtime, value: &Value) -> Result<Value, String> {
    if let Some(transfer) = take(state, value)? {
        remove(transfer);
    }
    Ok(Value::Null)
}

pub fn finish(app: &AppHandle, state: &Runtime, value: &Value) -> Result<Value, String> {
    let transfer = take(state, value)?.ok_or("This transfer has ended.")?;
    let size = transfer.file.metadata().map(|data| data.len());
    if let Ok(size) = size {
        if transfer
            .source_size
            .is_some_and(|original| size >= original)
        {
            remove(transfer);
            return Ok(Value::Null);
        }
        if size > 0
            && transfer
                .expected_size
                .is_none_or(|expected| expected == size)
        {
            let media = scene::describe(&transfer.path.to_string_lossy(), None, None)
                .ok_or("This file type could not be imported.")?;
            drop(transfer.file);
            return Ok(playable(app, state, media));
        }
    }
    remove(transfer);
    Err("The media transfer was incomplete.".into())
}

pub async fn export_image(
    window: &WebviewWindow,
    state: &Runtime,
    value: &Value,
) -> Result<Value, String> {
    let mut transfer = take(state, value)?.ok_or("This transfer has ended.")?;
    let result = save_image(window, &mut transfer).await;
    remove(transfer);
    result
}

async fn save_image(window: &WebviewWindow, transfer: &mut Transfer) -> Result<Value, String> {
    let name = transfer.path.file_name().ok_or("Invalid image name.")?;
    let extension = scene::extension(&name.to_string_lossy());
    let size = transfer.file.metadata().map_err(err)?.len();
    if transfer.source_size.is_some()
        || transfer.expected_size != Some(size)
        || size > 128 * 1024 * 1024
    {
        return Err("The image is too large or could not be transferred.".into());
    }
    transfer.file.rewind().map_err(err)?;
    let mut signature = [0; 8];
    transfer.file.read_exact(&mut signature).map_err(err)?;
    let (format, extensions): (_, &[_]) = match extension.as_str() {
        "png" if signature == *b"\x89PNG\r\n\x1a\n" => ("PNG image", &["png"]),
        "jpg" if signature.starts_with(&[0xff, 0xd8, 0xff]) => ("JPEG image", &["jpg", "jpeg"]),
        _ => return Err("Choose a valid PNG or JPG image.".into()),
    };
    let Some(chosen) = AsyncFileDialog::new()
        .set_parent(window)
        .set_title("Export image")
        .set_file_name(name.to_string_lossy())
        .add_filter(format, extensions)
        .save_file()
        .await
    else {
        return Ok(Value::Null);
    };
    let mut output = chosen.path().to_owned();
    let appended = output.extension().is_none();
    if appended {
        output.set_extension(&extension);
    }
    if !extensions.contains(&scene::extension(&output.to_string_lossy()).as_str()) {
        return Err(format!("Use the .{extension} extension for this image."));
    }
    let source = transfer.path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut source = File::open(source).map_err(err)?;
        let parent = output.parent().ok_or("Invalid export folder.")?;
        let mut file = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
        std::io::copy(&mut source, file.as_file_mut()).map_err(err)?;
        file.as_file().sync_all().map_err(err)?;
        if appended {
            file.persist_noclobber(&output).map_err(err)?;
        } else {
            file.persist(&output).map_err(err)?;
        }
        Ok(json!(output))
    })
    .await
    .map_err(err)?
}

// WebView2 can supply Explorer paths for dropped File objects. Virtual files
// without a path go through the same streaming transfer as compression output.
#[cfg(windows)]
pub fn listen_for_file_paths(window: &WebviewWindow) -> tauri::Result<()> {
    use tauri::Emitter;
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
        },
        WebMessageReceivedEventHandler, take_pwstr,
    };
    use windows_core::{Interface, PWSTR};

    let target = window.clone();
    window.with_webview(move |view| unsafe {
        let Ok(core) = view.controller().CoreWebView2() else {
            return;
        };
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let Ok(extra) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() else {
                return Ok(());
            };
            let Ok(files) = extra.AdditionalObjects() else {
                return Ok(());
            };
            let mut count = 0;
            files.Count(&mut count)?;
            if count == 0 {
                return Ok(());
            }
            let mut message = PWSTR::null();
            args.TryGetWebMessageAsString(&mut message)?;
            let message = take_pwstr(message);
            let Some(id) = message
                .strip_prefix("frame-drop:")
                .and_then(|id| Uuid::parse_str(id).ok())
            else {
                return Ok(());
            };
            let paths: Vec<_> = (0..count.min(2048))
                .map(|index| {
                    let file = files
                        .GetValueAtIndex(index)
                        .ok()?
                        .cast::<ICoreWebView2File>()
                        .ok()?;
                    let mut path = PWSTR::null();
                    file.Path(&mut path).ok()?;
                    let path = PathBuf::from(take_pwstr(path));
                    (path.is_absolute() && path.is_file()).then_some(path)
                })
                .collect();
            let _ = target.emit("frame-drop-paths", json!({"id":id,"paths":paths}));
            Ok(())
        }));
        let _ = core.add_WebMessageReceived(&handler, &mut 0);
    })
}
