#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod board_bundle;
mod card_ocr;
#[cfg(windows)]
mod document_association;
#[cfg(windows)]
mod eyedropper;
mod model_assets;
mod pinterest;
mod recovery;
mod scene;
mod transfers;
#[cfg(windows)]
mod updater;
mod video_posters;
mod web_video;
#[cfg(windows)]
mod website_preview;
mod x_video;

use base64::{Engine, engine::general_purpose::STANDARD};
use rfd::{AsyncFileDialog, AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};
use scene::{Media, describe, is_board, web_url};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent};
use uuid::Uuid;

struct Runtime {
    dirty: AtomicBool,
    closing: AtomicBool,
    recent: Mutex<Vec<PathBuf>>,
    allowed: Mutex<HashSet<PathBuf>>,
    previews: Mutex<HashMap<PathBuf, PathBuf>>,
    video_posters: Arc<video_posters::VideoPosters>,
    player_origin: String,
    profile: PathBuf,
    package_cache: PathBuf,
    transfers: Mutex<HashMap<Uuid, transfers::Transfer>>,
    client: reqwest::Client,
    recovery: Option<Arc<recovery::Recovery>>,
    #[cfg(windows)]
    startup_board: Mutex<Option<PathBuf>>,
    #[cfg(windows)]
    restart: Arc<Mutex<Option<updater::Restart>>>,
}

fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn close_previews(app: &AppHandle) {
    web_video::close_all(app);
    #[cfg(windows)]
    website_preview::close_all(app);
}

fn input<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn authorize(app: &AppHandle, state: &Runtime, media: &Media, result: &mut Value) {
    if let Some(path) = video_posters::key(media).and_then(|key| state.video_posters.find(&key)) {
        if app.asset_protocol_scope().allow_file(&path).is_ok() {
            result["cachedPosterPath"] = json!(path);
        }
    }
    let Some(path) = media.local_path() else {
        return;
    };
    if !path.is_file() {
        return;
    }
    let _ = app.asset_protocol_scope().allow_file(path);
    if media.kind == "model" {
        if let Some(parent) = path.parent() {
            let _ = app.asset_protocol_scope().allow_directory(parent, true);
        }
    }
    if let Ok(mut paths) = state.allowed.lock() {
        paths.insert(path.to_path_buf());
    }
    let ext = scene::extension(&media.path);
    if matches!(ext.as_str(), "psd" | "tif" | "tiff") {
        match raster_preview(app, state, path, &ext) {
            Some(preview) => result["previewPath"] = json!(preview),
            None => result["type"] = json!("file"),
        }
    }
    if matches!(ext.as_str(), "heic" | "heif" | "heics") {
        result["type"] = json!("file");
    }
}

fn raster_preview(app: &AppHandle, state: &Runtime, path: &Path, ext: &str) -> Option<PathBuf> {
    let mut previews = state.previews.lock().ok()?;
    if let Some(cached) = previews.get(path) {
        return Some(cached.clone());
    }
    let pixels = if ext == "psd" {
        let data = fs::read(path).ok()?;
        let doc = psd::Psd::from_bytes(&data).ok()?;
        image::DynamicImage::ImageRgba8(image::RgbaImage::from_raw(
            doc.width(),
            doc.height(),
            doc.rgba(),
        )?)
    } else {
        image::ImageReader::open(path)
            .ok()?
            .with_guessed_format()
            .ok()?
            .decode()
            .ok()?
    };
    let folder = state.profile.join("previews");
    fs::create_dir_all(&folder).ok()?;
    let file = folder.join(format!("{}.png", Uuid::new_v4()));
    if pixels.width() > 1800 || pixels.height() > 1800 {
        pixels.thumbnail(1800, 1800).save(&file).ok()?;
    } else {
        pixels.save(&file).ok()?;
    }
    app.asset_protocol_scope().allow_file(&file).ok()?;
    previews.insert(path.to_path_buf(), file.clone());
    Some(file)
}

fn playable(app: &AppHandle, state: &Runtime, media: Media) -> Value {
    let mut result = json!(media);
    authorize(app, state, &media, &mut result);
    result
}

fn media_paths(app: &AppHandle, state: &Runtime, paths: &[PathBuf]) -> Vec<Value> {
    paths
        .iter()
        .filter(|path| path.is_file() && !is_board(path))
        .filter_map(|path| {
            let media = describe(&path.to_string_lossy(), None, None)?;
            Some(playable(app, state, media))
        })
        .collect()
}

fn remember(state: &Runtime, path: &Path) {
    if let Ok(mut recent) = state.recent.lock() {
        recent.retain(|entry| entry != path);
        recent.insert(0, path.to_path_buf());
        recent.truncate(8);
        let _ = fs::create_dir_all(&state.profile);
        if let Ok(data) = serde_json::to_vec(&*recent) {
            let _ = fs::write(state.profile.join("recent.json"), data);
        }
    }
}

fn board_items(
    app: &AppHandle,
    state: &Runtime,
    data: &Value,
    directory: Option<&Path>,
) -> Result<Vec<Value>, String> {
    Ok(scene::items(data, directory)?
        .into_iter()
        .map(|(mut item, media)| {
            if let Some(media) = media {
                authorize(app, state, &media, &mut item);
            }
            item
        })
        .collect())
}

async fn open_board(app: &AppHandle, state: &Runtime, path: PathBuf) -> Result<Value, String> {
    if !is_board(&path) {
        return Err("Choose a .frame or .purgif board.".into());
    }
    let source = path.clone();
    let cache = state.package_cache.clone();
    let (data, extracted) =
        tauri::async_runtime::spawn_blocking(move || board_bundle::open(&source, &cache))
            .await
            .map_err(err)??;
    if let Some(folder) = &extracted {
        app.asset_protocol_scope()
            .allow_directory(folder, true)
            .map_err(err)?;
    }
    let response = board_response(
        app,
        state,
        &data,
        extracted.as_deref().or_else(|| path.parent()),
        Some(&path),
    )?;
    remember(state, &path);
    Ok(response)
}

fn board_response(
    app: &AppHandle,
    state: &Runtime,
    data: &Value,
    directory: Option<&Path>,
    path: Option<&Path>,
) -> Result<Value, String> {
    let elements = board_items(app, state, data, directory)?;
    let skipped = data["elements"]
        .as_array()
        .map_or(0, Vec::len)
        .saturating_sub(elements.len());
    let scale = data["currentScale"]
        .as_f64()
        .unwrap_or(1.0)
        .clamp(0.01, 8.0);
    Ok(json!({"filePath":path, "scene":{
        "elements":elements, "skipped":skipped, "currentScale":scale,
        "sections":scene::board_organization(data, "sections"),
        "savedViews":scene::board_organization(data, "savedViews"),
        "translate":{
            "translateX":data["translate"]["translateX"].as_f64().unwrap_or(0.0),
            "translateY":data["translate"]["translateY"].as_f64().unwrap_or(0.0)
        }
    }}))
}

async fn save_board(
    window: &WebviewWindow,
    state: &Runtime,
    mut value: Value,
) -> Result<Value, String> {
    let previous = PathBuf::from(input(&value, "path"));
    let mut path = previous.clone();
    if value["saveAs"].as_bool().unwrap_or(false)
        || scene::extension(&path.to_string_lossy()) != "frame"
    {
        let mut dialog = AsyncFileDialog::new()
            .set_parent(window)
            .set_title("Save board")
            .add_filter("Frame board", &["frame"])
            .set_file_name(format!(
                "{}.frame",
                previous
                    .file_stem()
                    .and_then(|name| name.to_str())
                    .unwrap_or("Untitled board")
            ));
        if let Some(parent) = previous.parent().filter(|path| path.is_dir()) {
            dialog = dialog.set_directory(parent);
        }
        let Some(selected) = dialog.save_file().await else {
            return Ok(Value::Null);
        };
        path = selected.path().to_path_buf();
        if scene::extension(&path.to_string_lossy()) != "frame" {
            path.set_extension("frame");
        }
    }
    let target = path.clone();
    let scene = value["scene"].take();
    let allowed = state.allowed.lock().map_err(err)?.clone();
    tauri::async_runtime::spawn_blocking(move || board_bundle::save(&target, scene, &allowed))
        .await
        .map_err(err)??;
    remember(state, &path);
    Ok(json!(path))
}

async fn resolve_link(
    state: &Runtime,
    link: &str,
    hint: Option<&str>,
) -> Result<Option<Media>, String> {
    let Some(mut url) = web_url(link.trim()) else {
        return Ok(None);
    };
    if pinterest::is_pin_link(&url) {
        return Ok(Some(pinterest::resolve(&state.client, url, hint).await));
    }
    if let Some(post) = x_video::Post::parse(&url) {
        return Ok(Some(x_video::resolve(&state.client, post, hint).await));
    }
    if hint == Some("webvideo") {
        if let Some(media) =
            describe(url.as_str(), None, None).filter(|media| media.kind == "video")
        {
            return Ok(Some(media));
        }
    }
    if let Some(media) = describe(url.as_str(), hint, None).filter(|media| media.kind != "website")
    {
        return Ok(Some(media));
    }
    if hint != Some("website") && scene::short_tiktok_url(&url) {
        for _ in 0..5 {
            let Ok(response) = state.client.get(url.clone()).send().await else {
                break;
            };
            let Some(target) = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
            else {
                break;
            };
            let Ok(next) = url.join(target) else {
                break;
            };
            url = next;
            if url.scheme() != "https" {
                break;
            }
            if let Some(media) =
                describe(url.as_str(), None, None).filter(|media| media.kind == "tiktok")
            {
                return Ok(Some(media));
            }
            if !scene::short_tiktok_url(&url) {
                break;
            }
        }
        // A browser can still follow a share page that needs JavaScript or cookies.
        return Ok(describe(link.trim(), Some("webvideo"), None));
    }
    let original = url.clone();
    let mut title = None;
    let mut thumbnail = None;
    for _ in 0..4 {
        if !scene::public_video_url(&url) {
            break;
        }
        let Ok(mut response) = state.client.get(url.clone()).send().await else {
            break;
        };
        if response.status().is_success() {
            let mime = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.split(';').next())
                .unwrap_or_default();
            if hint != Some("website") {
                let kind = mime
                    .split('/')
                    .next()
                    .filter(|kind| matches!(*kind, "image" | "video" | "audio" | "model"));
                if let Some(media) =
                    kind.and_then(|kind| describe(original.as_str(), Some(kind), None))
                {
                    return Ok(Some(media));
                }
            }
            if matches!(mime, "text/html" | "application/xhtml+xml" | "") {
                const MAX_HTML: usize = 256 * 1024;
                let mut bytes = Vec::new();
                while bytes.len() < MAX_HTML {
                    let Ok(Some(chunk)) = response.chunk().await else {
                        break;
                    };
                    bytes.extend_from_slice(&chunk[..chunk.len().min(MAX_HTML - bytes.len())]);
                }
                let document = scraper::Html::parse_document(&String::from_utf8_lossy(&bytes));
                let metadata = website_metadata(&document);
                title = metadata.title;
                thumbnail = metadata
                    .thumbnail
                    .and_then(|image| url.join(&image).ok())
                    .filter(scene::public_video_url)
                    .map(|image| image.to_string());
            }
            break;
        }
        if !response.status().is_redirection() {
            break;
        }
        let Some(next) = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|target| url.join(target).ok())
            .filter(scene::public_video_url)
        else {
            break;
        };
        url = next;
        if let Some(post) = x_video::Post::parse(&url) {
            return Ok(Some(x_video::resolve(&state.client, post, hint).await));
        }
        if let Some(media) = describe(url.as_str(), None, None).filter(|_| hint != Some("website"))
        {
            if media.src.is_some() {
                return Ok(describe(original.as_str(), Some(&media.kind), None));
            }
            return Ok(Some(media));
        }
    }
    Ok(
        describe(original.as_str(), Some("website"), None).map(|mut media| {
            if let Some(title) = title {
                media.name = title;
            }
            media.thumbnail = thumbnail;
            media
        }),
    )
}

struct WebsiteMetadata {
    title: Option<String>,
    thumbnail: Option<String>,
    video: bool,
}

fn website_metadata(document: &scraper::Html) -> WebsiteMetadata {
    use scraper::Selector;

    let first = |selector| document.select(&Selector::parse(selector).unwrap()).next();
    let meta = |selector| {
        first(selector)
            .and_then(|tag| tag.value().attr("content"))
            .filter(|content| !content.trim().is_empty())
    };
    let title = meta("meta[property='og:title']")
        .map(str::to_owned)
        .or_else(|| first("title").map(|tag| tag.text().collect::<String>()))
        .map(|title| {
            title
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(200)
                .collect::<String>()
        })
        .filter(|title| !title.is_empty());
    WebsiteMetadata {
        title,
        thumbnail: meta("meta[property='og:image'], meta[name='twitter:image']").map(str::to_owned),
        video: first("video[src]:not([src='']), video source[src]:not([src=''])").is_some()
            || meta("meta[property='og:video'], meta[property='og:video:url'], meta[property='og:video:secure_url']").is_some()
            || meta("meta[property='og:type']").is_some_and(|kind| kind.starts_with("video")),
    }
}

#[cfg(test)]
mod tests {
    use super::website_metadata;
    use scraper::Html;

    #[test]
    fn detects_video_metadata_and_reads_website_details() {
        let website = website_metadata(&Html::parse_document(
            r#"
            <title>  Research &amp; Design </title>
            <meta property="og:image" content="/card.png">
            <meta property="og:video" content="">
        "#,
        ));
        assert_eq!(website.title.as_deref(), Some("Research & Design"));
        assert_eq!(website.thumbnail.as_deref(), Some("/card.png"));
        assert!(!website.video);
        assert!(
            website_metadata(&Html::parse_document(
                r#"<video><source src="/clip.mp4"></video>"#
            ))
            .video
        );
        assert!(
            website_metadata(&Html::parse_document(
                r#"<meta property="og:type" content="video.other">"#
            ))
            .video
        );
    }
}

async fn discard(window: &WebviewWindow, action: &str) -> bool {
    let result = AsyncMessageDialog::new()
        .set_parent(window)
        .set_title("Unsaved board")
        .set_description("This board has unsaved changes.")
        .set_level(MessageLevel::Warning)
        .set_buttons(MessageButtons::OkCancelCustom(
            action.into(),
            "Keep editing".into(),
        ))
        .show()
        .await;
    result == MessageDialogResult::Ok
        || matches!(result, MessageDialogResult::Custom(choice) if choice == action)
}

fn window_state(window: &WebviewWindow) -> Value {
    json!({"pinned":window.is_always_on_top().unwrap_or(false), "maximized":window.is_maximized().unwrap_or(false)})
}

fn popup(window: &WebviewWindow, state: &Runtime, value: &Value) -> Result<(), String> {
    let options = &value["options"];
    let mut menu = MenuBuilder::new(window);
    if input(value, "kind") == "board" {
        menu = menu.text("new", "New board").text("open", "Open board…");
        let recent = state.recent.lock().map_err(err)?;
        if !recent.is_empty() {
            let mut submenu = SubmenuBuilder::new(window, "Open recent");
            for (index, path) in recent.iter().enumerate() {
                submenu = submenu.text(
                    format!("recent:{index}"),
                    path.file_name().unwrap_or_default().to_string_lossy(),
                );
            }
            menu = menu.item(&submenu.build().map_err(err)?);
        }
        let undo = MenuItemBuilder::with_id("undo", "Undo")
            .enabled(options["canUndo"].as_bool() == Some(true))
            .build(window)
            .map_err(err)?;
        let redo = MenuItemBuilder::with_id("redo", "Redo")
            .enabled(options["canRedo"].as_bool() == Some(true))
            .build(window)
            .map_err(err)?;
        menu = menu
            .separator()
            .item(&undo)
            .item(&redo)
            .separator()
            .text("save", "Save board")
            .text("save-as", "Save board as…")
            .separator()
            .text("organize", "Organize board…")
            .text("board-health", "Board Health…")
            .text("help", "Keyboard shortcuts…");
        #[cfg(windows)]
        {
            menu = menu
                .text("associate-boards", "Associate .frame files with Windows")
                .text("check-updates", "Check for updates…");
        }
    } else {
        menu = menu
            .text("paste", "Paste")
            .text("media", "Add media…")
            .text("link", "Add link…")
            .text("note", "Add note…")
            .separator();
        if options["selected"].as_bool() == Some(true) {
            menu = menu
                .text("copy", "Copy references")
                .text("duplicate", "Duplicate references");
        }
        if options["sectionSelected"].as_bool() == Some(true) {
            menu = menu.text("delete", "Delete section");
        } else if options["selected"].as_bool() == Some(true) {
            menu = menu.text("delete", "Delete reference");
        }
        if options["replace"].as_bool() == Some(true) {
            menu = menu.text("replace-link", "Replace with link…");
        }
        if options["video"].as_bool() == Some(true) {
            menu = menu.text("trim", "Edit video loop…");
        }
        if options["snapshot"].as_bool() == Some(true) {
            menu = menu.text("video-snapshot", "Capture frame");
        }
        if options["compress"].as_bool() == Some(true) {
            menu = menu.text("compress", "Compress video…");
        }
        if options["exportSelection"].as_bool() == Some(true) {
            menu = menu.text("export-selection", "Export selection…");
        }
        if options["canArrange"].as_bool() == Some(true) {
            menu = menu.text("arrange-selection", "Arrange…");
        }
        if options["selected"].as_bool() == Some(true) {
            menu = menu.text("tag-selection", "Edit tags…");
        }
        if options["canLock"].as_bool() == Some(true) {
            let label = if options["unlockSelection"].as_bool() == Some(true) { "Unlock position" } else { "Lock position" };
            menu = menu.text("lock-selection", label);
        }
        if options["offlineAvailable"].as_bool() == Some(true) {
            let label = if options["offlineSaved"].as_bool() == Some(true) { "Remove offline preview" } else { "Save offline preview" };
            menu = menu.text("context-offline-reference", label);
        }
        if options["image"].as_bool() == Some(true) {
            menu = menu.text("palette", "Extract color palette…").item(
                &SubmenuBuilder::new(window, "Export image")
                    .text("image-export-png", "PNG…")
                    .text("image-export-jpg", "JPG…")
                    .build()
                    .map_err(err)?,
            );
        }
        if options["openOriginal"].as_bool() == Some(true) {
            menu = menu.text("open-original", "Open original in browser");
        }
        if options["note"].as_bool() == Some(true) {
            menu = menu.text("note-edit", "Edit note…");
        }
        menu = menu.separator().text("fit", "Fit board to window");
    }
    let menu = menu.build().map_err(err)?;
    window
        .popup_menu_at(
            &menu,
            tauri::LogicalPosition::new(
                options["x"].as_f64().unwrap_or(0.0),
                options["y"].as_f64().unwrap_or(0.0),
            ),
        )
        .map_err(err)
}

#[cfg(windows)]
fn copy_refs(elements: &Value) -> Result<(), String> {
    use clipboard_win::{formats::RawData, register_format, set_clipboard};
    let format =
        register_format("application/x-frame-references").ok_or("Clipboard format unavailable.")?;
    let contents =
        serde_json::to_vec(&json!({"format":"frame","elements":elements})).map_err(err)?;
    set_clipboard(RawData(format.get()), contents).map_err(err)
}

#[cfg(not(windows))]
fn copy_refs(elements: &Value) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(err)?;
    clipboard
        .set_text(json!({"format":"frame","elements":elements}).to_string())
        .map_err(err)
}

async fn paste(app: &AppHandle, state: &Runtime) -> Result<Value, String> {
    #[cfg(windows)]
    {
        use clipboard_win::{
            formats::{FileList, RawData},
            get_clipboard, register_format,
        };
        if let Some(format) = register_format("application/x-frame-references") {
            if let Ok(contents) = get_clipboard::<Vec<u8>, _>(RawData(format.get())) {
                if let Ok(value) = serde_json::from_slice::<Value>(&contents) {
                    return Ok(json!({"items":board_items(app,state,&value,None)?}));
                }
            }
        }
        if let Ok(files) = get_clipboard::<Vec<PathBuf>, _>(FileList) {
            if let Some(first) = media_paths(app, state, &files).into_iter().next() {
                return Ok(first);
            }
        }
    }
    let mut clipboard = arboard::Clipboard::new().map_err(err)?;
    let text = clipboard.get_text().unwrap_or_default();
    if let Some(url) = web_url(text.trim()) {
        drop(clipboard);
        if pinterest::board_path(&url).is_some() || pinterest::short_link(&url) {
            return Ok(json!({"pinterestLink": url.as_str()}));
        }
        return Ok(resolve_link(state, &text, None)
            .await?
            .map_or(Value::Null, |media| playable(app, state, media)));
    }
    if let Ok(image) = clipboard.get_image() {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, image.width as u32, image.height as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .map_err(err)?
            .write_image_data(&image.bytes)
            .map_err(err)?;
        return Ok(json!(describe(
            &format!("data:image/png;base64,{}", STANDARD.encode(bytes)),
            None,
            None
        )));
    }
    Ok(json!(describe(&text, Some("text"), None)))
}

#[tauri::command]
async fn frame_request(
    window: WebviewWindow,
    state: State<'_, Runtime>,
    action: String,
    payload: Value,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("Unavailable outside the Frame canvas.".into());
    }
    let app = window.app_handle();
    let state: &Runtime = &state;
    match action.as_str() {
        "window-state" => Ok(window_state(&window)),
        "window-bounds" => {
            let pos = window.outer_position().map_err(err)?;
            Ok(json!({"x":pos.x,"y":pos.y,"scale":window.scale_factor().unwrap_or(1.0)}))
        }
        "window-move" => {
            if let (Some(x), Some(y)) = (payload["x"].as_f64(), payload["y"].as_f64()) {
                window
                    .set_position(tauri::PhysicalPosition::new(
                        x.round() as i32,
                        y.round() as i32,
                    ))
                    .map_err(err)?;
            }
            Ok(Value::Null)
        }
        "window-action" => {
            match input(&payload, "action") {
                "minimize" => window.minimize().map_err(err)?,
                "maximize" => {
                    if window.is_maximized().map_err(err)? {
                        window.unmaximize().map_err(err)?;
                    } else {
                        window.maximize().map_err(err)?;
                    }
                }
                "pin" => window
                    .set_always_on_top(!window.is_always_on_top().unwrap_or(false))
                    .map_err(err)?,
                "drag" => window.start_dragging().map_err(err)?,
                "close" => {
                    if !state.dirty.load(Ordering::Relaxed)
                        || discard(&window, "Close without saving").await
                    {
                        state.closing.store(true, Ordering::Relaxed);
                        if let Some(recovery) = state.recovery.clone() {
                            let _ = tauri::async_runtime::spawn_blocking(move || recovery.close())
                                .await;
                        }
                        close_previews(app);
                        window.close().map_err(err)?;
                    }
                    return Ok(Value::Null);
                }
                _ => {}
            };
            let _ = window.emit("frame-window-state", window_state(&window));
            Ok(Value::Null)
        }
        "dirty" => {
            state.dirty.store(
                payload["value"].as_bool().unwrap_or(false),
                Ordering::Relaxed,
            );
            Ok(Value::Null)
        }
        "discard" => Ok(json!(discard(&window, input(&payload, "action")).await)),
        "origin" => Ok(json!(state.player_origin)),
        #[cfg(windows)]
        "startup-board" => Ok(json!(state.startup_board.lock().map_err(err)?.take())),
        #[cfg(windows)]
        "associate-boards" => Ok(json!(document_association::associate()?)),
        #[cfg(windows)]
        "check-update" => updater::check(input(&payload, "token").trim()).await,
        #[cfg(windows)]
        "install-update" => {
            if state.dirty.load(Ordering::Acquire) || state.closing.load(Ordering::Acquire) {
                return Err("Save your board before updating Frame.".into());
            }
            let board = payload["board"]
                .as_str()
                .map(PathBuf::from)
                .filter(|path| path.is_file() && is_board(path));
            let prepared = updater::prepare(
                &state.profile,
                input(&payload, "version"),
                input(&payload, "token").trim(),
            )
            .await?;
            if state.dirty.load(Ordering::Acquire) || state.closing.swap(true, Ordering::AcqRel) {
                return Err("Save your board before updating Frame.".into());
            }
            let installed = tauri::async_runtime::spawn_blocking(move || prepared.install(board))
                .await
                .map_err(err)
                .and_then(|result| result);
            let restart = match installed {
                Ok(restart) => restart,
                Err(error) => {
                    state.closing.store(false, Ordering::Release);
                    return Err(error);
                }
            };
            *state.restart.lock().map_err(err)? = Some(restart);
            if let Some(recovery) = state.recovery.clone() {
                let _ = tauri::async_runtime::spawn_blocking(move || recovery.close()).await;
            }
            close_previews(app);
            app.exit(0);
            Ok(Value::Null)
        }
        "select-board" => match AsyncFileDialog::new()
            .set_parent(&window)
            .set_title("Open board")
            .add_filter("Frame and AnimRef boards", &["frame", "purgif"])
            .pick_file()
            .await
        {
            Some(file) => open_board(app, state, file.path().to_path_buf()).await,
            None => Ok(Value::Null),
        },
        "open-board" => open_board(app, state, PathBuf::from(input(&payload, "path"))).await,
        "save-board" => save_board(&window, state, payload).await,
        "board-health" => {
            let allowed = state.allowed.lock().map_err(err)?.clone();
            let board = PathBuf::from(input(&payload, "path"));
            let known = state.recent.lock().map_err(err)?.contains(&board);
            tauri::async_runtime::spawn_blocking(move || {
                let mut report = board_bundle::health(&payload["scene"], &allowed)?;
                if known {
                    report["archiveBytes"] = json!(fs::metadata(board).ok().map(|meta| meta.len()));
                }
                Ok(report)
            })
            .await
            .map_err(err)?
        }
        "recovery-write" | "recovery-clear" | "recovery-list" | "recovery-open"
        | "recovery-discard" => {
            let store = state
                .recovery
                .clone()
                .ok_or("Recovery is unavailable for this installation.")?;
            let action = action.to_string();
            let cache = state.package_cache.clone();
            let allowed = if action == "recovery-write" {
                state.allowed.lock().map_err(err)?.clone()
            } else {
                HashSet::new()
            };
            let result = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
                match action.as_str() {
                    "recovery-write" => {
                        store.write(
                            payload["scene"].clone(),
                            input(&payload, "title"),
                            &allowed,
                        )?;
                        Ok((Value::Null, None))
                    }
                    "recovery-clear" => {
                        store.clear()?;
                        Ok((Value::Null, None))
                    }
                    "recovery-list" => Ok((json!(store.list()?), None)),
                    _ => {
                        let id = Uuid::parse_str(input(&payload, "id")).map_err(err)?;
                        if action == "recovery-discard" {
                            store.discard(id)?;
                            Ok((Value::Null, None))
                        } else {
                            let (scene, folder) = store.restore(id, &cache)?;
                            Ok((scene, Some(folder)))
                        }
                    }
                }
            })
            .await
            .map_err(err)??;
            match result {
                (scene, Some(folder)) => {
                    app.asset_protocol_scope()
                        .allow_directory(&folder, true)
                        .map_err(err)?;
                    board_response(app, state, &scene, Some(&folder), None)
                }
                (value, None) => Ok(value),
            }
        }
        "select-media" => {
            let files = AsyncFileDialog::new()
                .set_parent(&window)
                .set_title("Add media or files")
                .pick_files()
                .await
                .unwrap_or_default();
            let paths: Vec<_> = files
                .into_iter()
                .map(|file| file.path().to_path_buf())
                .collect();
            Ok(json!(media_paths(app, state, &paths)))
        }
        "drop-files" => {
            let paths: Vec<PathBuf> =
                serde_json::from_value(payload["paths"].clone()).unwrap_or_default();
            let board = paths.iter().find(|path| is_board(path) && path.is_file());
            let items = media_paths(app, state, &paths);
            Ok(
                json!({"board":board,"skipped":paths.len().saturating_sub(items.len()+usize::from(board.is_some())),"items":items}),
            )
        }
        "resolve-link" => {
            Ok(
                resolve_link(state, input(&payload, "link"), payload["hint"].as_str())
                    .await?
                    .map_or(Value::Null, |media| playable(app, state, media)),
            )
        }
        "pinterest-board" => {
            let Some(link) = web_url(input(&payload, "link")) else { return Ok(Value::Null); };
            Ok(json!(pinterest::import_board(&state.client, link).await?))
        }
        #[cfg(windows)]
        "website-preview" => {
            if state.closing.load(Ordering::Relaxed) {
                return Err("The Frame canvas is closing.".into());
            }
            Ok(json!(
                website_preview::capture(app, input(&payload, "link")).await?
            ))
        }
        #[cfg(windows)]
        "website-live-open" => {
            if state.closing.load(Ordering::Relaxed) {
                return Err("The Frame canvas is closing.".into());
            }
            website_preview::open_live(app, &payload).await?;
            Ok(Value::Null)
        }
        #[cfg(windows)]
        "website-live-control" => {
            website_preview::control_live(app, &payload).await?;
            Ok(Value::Null)
        }
        "open-website" => {
            let url = web_url(input(&payload, "link")).ok_or("Enter a valid website URL.")?;
            open::that_detached(url.as_str()).map_err(err)?;
            Ok(Value::Null)
        }
        "report-bug" => {
            let mut url = reqwest::Url::parse("https://github.com/youngmin2k/Frame/issues/new")
                .map_err(err)?;
            let body = format!(
                "### Steps to reproduce\n\n1. \n2. \n\n### Expected behavior\n\n\n### What happened\n\n\n### Frame version\n\n{}\n\n### Screenshots or logs (optional)\n",
                app.package_info().version
            );
            url.query_pairs_mut().append_pair("body", &body);
            open::that_detached(url.as_str()).map_err(err)?;
            Ok(Value::Null)
        }
        "transfer-begin" => transfers::begin(state, &payload),
        "transfer-finish" => transfers::finish(app, state, &payload),
        "transfer-cancel" => transfers::cancel(state, &payload),
        "image-export" => transfers::export_image(&window, state, &payload).await,
        "copy" => {
            copy_refs(&payload["elements"])?;
            Ok(Value::Null)
        }
        "copy-color" => {
            let color = input(&payload, "color");
            if !color.strip_prefix('#').is_some_and(|hex| {
                hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit())
            }) {
                return Err("Enter a valid HEX color.".into());
            }
            let mut clipboard = arboard::Clipboard::new().map_err(err)?;
            clipboard.set_text(color).map_err(err)?;
            Ok(Value::Null)
        }
        #[cfg(windows)]
        "pick-screen-color" => {
            let id = Uuid::parse_str(input(&payload, "id")).map_err(err)?;
            Ok(json!(eyedropper::pick(id).await?))
        }
        #[cfg(windows)]
        "cancel-screen-color" => {
            eyedropper::cancel(Uuid::parse_str(input(&payload, "id")).map_err(err)?);
            Ok(Value::Null)
        }
        "paste" => paste(app, state).await,
        "menu" => {
            popup(&window, state, &payload)?;
            Ok(Value::Null)
        }
        "open-file" => {
            let path = PathBuf::from(input(&payload, "path"));
            if !state.allowed.lock().map_err(err)?.contains(&path) {
                return Err("Choose this file from the board first.".into());
            }
            open::that_detached(path).map_err(err)?;
            Ok(Value::Null)
        }
        "web-video-control" => {
            web_video::control(app, &payload)?;
            Ok(Value::Null)
        }
        "web-video-panel" => {
            web_video::open_panel(app, input(&payload, "link"))?;
            Ok(Value::Null)
        }
        _ => Err("Unknown Frame action.".into()),
    }
}

fn player_server() -> Result<String, String> {
    let server = tiny_http::Server::http("127.0.0.1:0").map_err(err)?;
    let address = server
        .server_addr()
        .to_ip()
        .ok_or("Could not open local player.")?;
    std::thread::spawn(move || {
        for request in server.incoming_requests() {
            let asset = match request.url().split('?').next() {
                Some("/youtube.html") => Some((include_str!("../../youtube.html"), "text/html")),
                Some("/youtube.js") => Some((include_str!("../../youtube.js"), "text/javascript")),
                Some("/youtube.css") => Some((include_str!("../../youtube.css"), "text/css")),
                _ => None,
            };
            let response = if let Some((content, mime)) =
                asset.filter(|_| request.method() == &tiny_http::Method::Get)
            {
                tiny_http::Response::from_string(content)
                    .with_header(tiny_http::Header::from_bytes("Content-Type",format!("{mime}; charset=utf-8")).unwrap())
                    .with_header(tiny_http::Header::from_bytes("Content-Security-Policy","default-src 'none'; script-src 'self' https://www.youtube.com https://s.ytimg.com; style-src 'self'; frame-src https://www.youtube.com; base-uri 'none'").unwrap())
                    .with_header(tiny_http::Header::from_bytes("Referrer-Policy","strict-origin-when-cross-origin").unwrap())
            } else {
                tiny_http::Response::from_string("").with_status_code(404)
            };
            let _ = request.respond(response);
        }
    });
    Ok(format!("http://{address}"))
}

#[tauri::command]
async fn pinterest_search_image(window: WebviewWindow, state: State<'_, Runtime>, link: String) -> Result<tauri::ipc::Response, String> {
    if window.label() != "main" {
        return Err("Unavailable outside the Frame canvas.".into());
    }
    let url = pinterest::cdn_image(&link).ok_or("Choose a Pinterest image on the board.")?;
    let mut response = state.client.get(url).send().await.map_err(err)?.error_for_status().map_err(err)?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(err)? {
        if bytes.len() + chunk.len() > 5 * 1024 * 1024 {
            return Err("The Pinterest image is too large to scan.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn website_frame(window: WebviewWindow, id: u32) -> Result<tauri::ipc::Response, String> {
    if window.label() != "main" {
        return Err("Unavailable outside the Frame canvas.".into());
    }
    #[cfg(windows)]
    return website_preview::live_frame(window.app_handle(), id).await;
    #[cfg(not(windows))]
    {
        let _ = id;
        Err("Interactive website previews are available on Windows.".into())
    }
}

fn main() {
    #[cfg(windows)]
    if let Some(result) = document_association::installer_command() {
        if result.is_err() {
            std::process::exit(1);
        }
        return;
    }
    #[cfg(windows)]
    let startup_board = updater::startup();
    #[cfg(windows)]
    document_association::repair_default_icon();
    #[cfg(windows)]
    let restart = Arc::new(Mutex::new(None));
    #[cfg(windows)]
    let pending_restart = restart.clone();
    let package_cache = tempfile::Builder::new()
        .prefix("frame-media-")
        .tempdir()
        .expect("Could not create the Frame media cache");
    let cache_path = package_cache.path().to_path_buf();
    let app = tauri::Builder::default()
        .setup(move |app| {
            let origin = player_server().map_err(std::io::Error::other)?;
            let profile = app.path().app_local_data_dir()?;
            let recovery = recovery::Recovery::new(&profile).ok().map(Arc::new);
            let recent = fs::read(profile.join("recent.json"))
                .ok()
                .and_then(|data| serde_json::from_slice(&data).ok())
                .unwrap_or_default();
            app.manage(Runtime {
                dirty: false.into(),
                closing: false.into(),
                recent: Mutex::new(recent),
                allowed: Mutex::new(HashSet::new()),
                previews: Mutex::new(HashMap::new()),
                video_posters: Arc::new(video_posters::VideoPosters::new(&profile)),
                player_origin: origin,
                profile,
                package_cache: cache_path,
                transfers: Mutex::default(),
                recovery,
                #[cfg(windows)]
                startup_board: Mutex::new(startup_board),
                #[cfg(windows)]
                restart: pending_restart,
                client: reqwest::Client::builder()
                    .timeout(Duration::from_secs(6))
                    .redirect(reqwest::redirect::Policy::none())
                    .build()?,
            });
            #[cfg(windows)]
            transfers::listen_for_file_paths(&app.get_webview_window("main").unwrap())?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            let command = event.id().as_ref();
            if let Some(index) = command
                .strip_prefix("recent:")
                .and_then(|s| s.parse::<usize>().ok())
            {
                let state = app.state::<Runtime>();
                if let Ok(recent) = state.recent.lock() {
                    if let Some(path) = recent.get(index) {
                        let _ = app.emit_to(
                            "main",
                            "frame-command",
                            json!({"command":"open-path","value":path}),
                        );
                    }
                }
            } else {
                let _ = app.emit_to("main", "frame-command", json!({"command":command}));
            }
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    let state = window.state::<Runtime>();
                    if state.dirty.load(Ordering::Relaxed) && !state.closing.load(Ordering::Relaxed)
                    {
                        api.prevent_close();
                        let _ = window.emit("frame-command", json!({"command":"close"}));
                    } else {
                        state.closing.store(true, Ordering::Relaxed);
                        let app = window.app_handle().clone();
                        std::thread::spawn(move || close_previews(&app));
                    }
                }
                WindowEvent::Resized(_) => {
                    if let Some(main) = window.app_handle().get_webview_window("main") {
                        let _ = main.emit("frame-window-state", window_state(&main));
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            card_ocr::recognize_card_text,
            pinterest_search_image,
            frame_request,
            transfers::write_media_chunk,
            web_video::capture_web_video_frame,
            web_video::capture_remote_video_frame,
            web_video::start_web_video,
            website_frame
        ])
        .build(tauri::generate_context!())
        .expect("Frame could not start");
    let exit_code = app.run_return(|_, _| {});
    drop(package_cache);
    #[cfg(windows)]
    if let Some(restart) = restart.lock().ok().and_then(|mut pending| pending.take()) {
        if let Err(error) = restart.launch() {
            rfd::MessageDialog::new()
                .set_title("Frame update")
                .set_description(error)
                .show();
        }
    }
    std::process::exit(exit_code);
}
