use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};
use tauri::{
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    ipc::{Channel, Response},
};

use crate::{Runtime, err, input, pinterest, scene, video_posters, x_video};

const PLAYER_ARGS: &str = "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required";

#[cfg(windows)]
use {webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8, windows_core::Interface};

#[derive(Clone, Serialize)]
struct Status {
    id: u32,
    status: Value,
}

#[derive(Deserialize)]
struct VideoSample {
    status: Option<Value>,
    jpeg: Option<String>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
pub struct Preview {
    pixels: u32,
    interval: u64,
}

impl Default for Preview {
    fn default() -> Self {
        Self {
            pixels: 700,
            interval: 50,
        }
    }
}

impl Preview {
    fn bounded(self) -> Self {
        Self {
            pixels: self.pixels.clamp(160, 700),
            interval: self.interval.clamp(50, 200),
        }
    }
}

struct Player {
    active: AtomicBool,
    interval: AtomicU64,
}

fn active_players() -> &'static Mutex<HashMap<u32, Arc<Player>>> {
    static PLAYERS: OnceLock<Mutex<HashMap<u32, Arc<Player>>>> = OnceLock::new();
    PLAYERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn label(id: u32) -> String {
    format!("web-video-canvas-{id}")
}

fn page(link: &str) -> Result<(url::Url, scene::Media, &'static str), String> {
    let media = scene::describe(link, Some("webvideo"), None)
        .filter(|media| matches!(media.kind.as_str(), "youtube" | "tiktok" | "webvideo"))
        .ok_or("Choose a public video URL.")?;
    let original = scene::web_url(&media.path).ok_or("Invalid video URL.")?;
    if let Some(post) = x_video::Post::parse(&original) {
        return Ok((post.embed(), media, "x"));
    }
    if let Some(id) = pinterest::pin_id(&original) {
        let mut media = media;
        media.video_id = Some(id.clone());
        return Ok((pinterest::video_embed(&id), media, "pinterest"));
    }
    let url = match media.kind.as_str() {
        "tiktok" => scene::tiktok_page(&media).ok_or("Invalid TikTok video URL.")?,
        "youtube" => {
            let mut page = url::Url::parse("https://www.youtube.com/watch").map_err(err)?;
            page.query_pairs_mut().append_pair(
                "v",
                media
                    .video_id
                    .as_deref()
                    .ok_or("Missing YouTube video ID.")?,
            );
            page
        }
        _ => scene::platform_video_page(&original)
            .map(|(_, page)| page)
            .unwrap_or(original),
    };
    let provider = match media.kind.as_str() {
        "tiktok" => "tiktok",
        "youtube" => "youtube",
        _ => "webvideo",
    };
    Ok((url, media, provider))
}

fn allowed(url: &url::Url, provider: &str) -> bool {
    if !scene::public_video_url(url) {
        return false;
    }
    match provider {
        "tiktok" => matches!(
            url.host_str(),
            Some("www.tiktok.com" | "m.tiktok.com" | "tiktok.com")
        ),
        "youtube" => matches!(
            url.host_str(),
            Some("www.youtube.com" | "m.youtube.com" | "youtube.com" | "consent.youtube.com")
        ),
        "pinterest" => url.host_str() == Some(pinterest::EMBED_HOST),
        "x" => url.host_str() == Some(x_video::EMBED_HOST),
        _ => true,
    }
}

#[tauri::command]
pub async fn start_web_video(
    window: WebviewWindow,
    id: u32,
    link: String,
    playing: bool,
    time: f64,
    muted: bool,
    preview: Option<Preview>,
    frames: Channel<Response>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Unavailable outside the Frame canvas.".into());
    }
    let app = window.app_handle();
    if let Some(existing) = app.get_webview_window(&label(id)) {
        return script(&existing, "show", &Value::Null);
    }
    let (url, media, provider) = page(&link)?;
    let posters = window.state::<Runtime>().video_posters.clone();
    let poster = video_posters::key(&media)
        .filter(|key| posters.find(key).is_none())
        .map(|key| (posters, key));
    let preview = preview.unwrap_or_default().bounded();
    let config = json!({"provider":provider,"postId":media.video_id,"playing":playing,"time":time.max(0.0),"muted":muted,"preview":preview});
    let initialization = format!(
        "{}\nstartFrameVideo({config});",
        include_str!("web-video-page.js")
    );
    let source = WebviewWindowBuilder::new(app, label(id), WebviewUrl::External(url))
        .inner_size(940.0, 700.0)
        .visible(false)
        .skip_taskbar(true)
        .decorations(false)
        .focused(false)
        .data_directory(
            app.path()
                .app_local_data_dir()
                .map_err(err)?
                .join("tiktok-webview"),
        )
        .additional_browser_args(PLAYER_ARGS)
        .on_navigation(move |url| allowed(url, provider))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .initialization_script(initialization)
        .build()
        .map_err(err)?;
    if let Err(error) = attach_frame_channel(&source, window.clone(), id, preview, frames, poster) {
        let _ = source.destroy();
        return Err(error);
    }
    Ok(())
}

#[cfg(windows)]
fn attach_frame_channel(
    source: &WebviewWindow,
    main: WebviewWindow,
    id: u32,
    preview: Preview,
    frames: Channel<Response>,
    mut poster: Option<(Arc<video_posters::VideoPosters>, String)>,
) -> Result<(), String> {
    use webview2_com::ExecuteScriptCompletedHandler;
    let state = Arc::new(Player {
        active: AtomicBool::new(true),
        interval: AtomicU64::new(preview.interval),
    });
    active_players()
        .lock()
        .map_err(err)?
        .insert(id, state.clone());
    activate_capture_surface(source)?;
    let app = main.app_handle().clone();
    let pending = Arc::new(AtomicBool::new(false));
    let label = label(id);
    let (send, receive) = std::sync::mpsc::sync_channel::<VideoSample>(2);
    std::thread::spawn(move || {
        while let Some(source) = app.get_webview_window(&label) {
            std::thread::sleep(Duration::from_millis(
                if state.active.load(Ordering::Relaxed) {
                    state.interval.load(Ordering::Relaxed) - 2
                } else {
                    200
                },
            ));
            for sample in receive.try_iter() {
                if let Some(status) = sample.status {
                    let _ = main.emit("frame-web-video-status", Status { id, status });
                }
                if let Some(jpeg) = sample.jpeg {
                    if let Ok(bytes) = STANDARD.decode(jpeg) {
                        let first = poster
                            .take()
                            .map(|(cache, key)| (cache, key, bytes.clone()));
                        let _ = frames.send(Response::new(bytes));
                        if let Some((cache, key, jpeg)) = first {
                            let _ = cache.store(&key, &jpeg);
                        }
                    }
                }
            }
            if !state.active.load(Ordering::Relaxed) || pending.swap(true, Ordering::Relaxed) {
                continue;
            }
            let (sender, callback_pending) = (send.clone(), pending.clone());
            let result = source.with_webview(move |view| {
                let failure_pending = callback_pending.clone();
                let result = unsafe {
                    view.controller().CoreWebView2().and_then(|core| {
                        let handler =
                            ExecuteScriptCompletedHandler::create(Box::new(move |result, text| {
                                callback_pending.store(false, Ordering::Relaxed);
                                if result.is_err() || text.len() > 1_000_000 {
                                    return Ok(());
                                }
                                if let Ok(sample) = serde_json::from_str::<VideoSample>(&text) {
                                    let _ = sender.try_send(sample);
                                }
                                Ok(())
                            }));
                        core.ExecuteScript(
                            windows_core::w!("window.frameVideoSnapshot?.() ?? null"),
                            &handler,
                        )
                    })
                };
                if result.is_err() {
                    failure_pending.store(false, Ordering::Relaxed);
                }
            });
            if result.is_err() {
                pending.store(false, Ordering::Relaxed);
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn capture_web_video_frame(window: WebviewWindow, id: u32) -> Result<Response, String> {
    if window.label() != "main" {
        return Err("Unavailable outside the Frame canvas.".into());
    }
    #[cfg(windows)]
    {
        let player = window
            .app_handle()
            .get_webview_window(&label(id))
            .ok_or("Hover over the video until it loads, then capture a frame.")?;
        let token = uuid::Uuid::new_v4();
        let result = read_web_video_frame(&player, token, None).await;
        let _ = player.eval(format!("window.frameVideoCapture?.(\"{token}\", -1)"));
        result.map(Response::new)
    }
    #[cfg(not(windows))]
    {
        let _ = id;
        Err("Web video frame capture is supported on Windows.".into())
    }
}

#[cfg(windows)]
fn activate_capture_surface(source: &WebviewWindow) -> Result<(), String> {
    source
        .with_webview(|view| unsafe {
            if let Ok(core) = view
                .controller()
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_8>())
            {
                let _ = core.SetIsMuted(true);
            }
            let _ = view.controller().SetIsVisible(true);
        })
        .map_err(err)
}

#[tauri::command]
pub async fn capture_remote_video_frame(
    window: WebviewWindow,
    link: String,
    time: f64,
) -> Result<Response, String> {
    if window.label() != "main" || !time.is_finite() || time < 0.0 {
        return Err("Choose a valid frame on the canvas.".into());
    }
    #[cfg(windows)]
    {
        let url = scene::web_url(&link)
            .filter(scene::public_video_url)
            .ok_or("The source must be a public HTTPS video.")?;
        let token = uuid::Uuid::new_v4();
        let script = format!(
            "{}\nstartFrameVideo({{captureOnly:true, preview:{{}}}});",
            include_str!("web-video-page.js")
        );
        let app = window.app_handle();
        let player = WebviewWindowBuilder::new(
            app,
            format!("web-video-capture-{token}"),
            WebviewUrl::External(url),
        )
        .inner_size(640.0, 400.0)
        .visible(false)
        .skip_taskbar(true)
        .focused(false)
        .data_directory(
            app.path()
                .app_local_data_dir()
                .map_err(err)?
                .join("tiktok-webview"),
        )
        .additional_browser_args(PLAYER_ARGS)
        .on_navigation(scene::public_video_url)
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .initialization_script(script)
        .build()
        .map_err(err)?;
        let result = match activate_capture_surface(&player) {
            Ok(()) => read_web_video_frame(&player, token, Some(time)).await,
            Err(error) => Err(error),
        };
        let _ = player.destroy();
        result.map(Response::new)
    }
    #[cfg(not(windows))]
    {
        let _ = link;
        Err("Web video frame capture is supported on Windows.".into())
    }
}

#[cfg(windows)]
async fn read_web_video_frame(
    window: &WebviewWindow,
    token: uuid::Uuid,
    time: Option<f64>,
) -> Result<Vec<u8>, String> {
    const CHUNK: usize = 524_288;
    const MAX_BYTES: usize = 128 * 1024 * 1024;

    let function = format!("window.frameVideoCapture?.(\"{token}\"");
    let startup =
        std::time::Instant::now() + Duration::from_secs(if time.is_some() { 8 } else { 0 });
    let begin = format!("{function}, null, {}) ?? false", json!(time));
    loop {
        if capture_script(window, begin.clone()).await? == "true" {
            break;
        }
        if std::time::Instant::now() >= startup {
            return Err("Wait for the video frame to load.".into());
        }
        capture_wait(100).await?;
    }
    let mut bytes = Vec::new();
    let mut offset = 0;
    let deadline =
        std::time::Instant::now() + Duration::from_secs(if time.is_some() { 16 } else { 12 });
    while std::time::Instant::now() < deadline {
        let response = capture_script(window, format!("{function}, {offset}) ?? null")).await?;
        let chunk: Option<String> = serde_json::from_str(&response).map_err(err)?;
        if let Some(chunk) = chunk {
            if let Some(error) = chunk.strip_prefix('!') {
                return Err(error.chars().take(200).collect());
            }
            let decoded = STANDARD.decode(&chunk).map_err(err)?;
            if chunk.len() > CHUNK || bytes.len() + decoded.len() > MAX_BYTES {
                return Err("This frame is too large to capture.".into());
            }
            bytes.extend(decoded);
            if chunk.len() < CHUNK {
                if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                    return Ok(bytes);
                }
                return Err("The video frame could not be captured.".into());
            }
            offset += chunk.len();
        } else {
            capture_wait(45).await?;
        }
    }
    Err("The video frame took too long to capture.".into())
}

#[cfg(windows)]
async fn capture_wait(millis: u64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || std::thread::sleep(Duration::from_millis(millis)))
        .await
        .map_err(err)
}

#[cfg(windows)]
async fn capture_script(window: &WebviewWindow, script: String) -> Result<String, String> {
    use webview2_com::ExecuteScriptCompletedHandler;
    use windows_core::HSTRING;

    let (send, receive) = std::sync::mpsc::sync_channel(1);
    window
        .with_webview(move |view| unsafe {
            let response = send.clone();
            let callback = ExecuteScriptCompletedHandler::create(Box::new(move |status, text| {
                let _ = response.try_send(status.map_err(err).and_then(|_| {
                    if text.len() <= 525_000 {
                        Ok(text)
                    } else {
                        Err("Invalid snapshot response.".into())
                    }
                }));
                Ok(())
            }));
            let result = view
                .controller()
                .CoreWebView2()
                .and_then(|core| core.ExecuteScript(&HSTRING::from(script), &callback));
            if let Err(error) = result {
                let _ = send.try_send(Err(err(error)));
            }
        })
        .map_err(err)?;
    tauri::async_runtime::spawn_blocking(move || {
        receive.recv_timeout(Duration::from_secs(3)).map_err(err)?
    })
    .await
    .map_err(err)?
}

#[cfg(not(windows))]
fn attach_frame_channel(
    _: &WebviewWindow,
    _: WebviewWindow,
    _: u32,
    _: Preview,
    _: Channel<Response>,
    _: Option<(Arc<video_posters::VideoPosters>, String)>,
) -> Result<(), String> {
    Err("Web video playback is supported on Windows.".into())
}

fn script(window: &WebviewWindow, action: &str, value: &Value) -> Result<(), String> {
    #[cfg(windows)]
    if matches!(action, "hide" | "mute") {
        let muted = action == "hide" || value.as_bool().unwrap_or(true);
        window
            .with_webview(move |view| unsafe {
                if let Ok(core) = view
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.cast::<ICoreWebView2_8>())
                {
                    let _ = core.SetIsMuted(muted);
                }
            })
            .map_err(err)?;
    }
    window
        .eval(format!(
            "window.frameVideoControl?.({},{});",
            json!(action),
            value
        ))
        .map_err(err)
}

pub fn control(app: &AppHandle, payload: &Value) -> Result<(), String> {
    let Some(id) = payload["id"].as_u64().filter(|id| *id <= u32::MAX as u64) else {
        return Ok(());
    };
    let Some(player) = app.get_webview_window(&label(id as u32)) else {
        return Ok(());
    };
    let action = input(payload, "type");
    if action == "close" {
        active_players().lock().map_err(err)?.remove(&(id as u32));
        player.destroy().map_err(err)
    } else {
        if matches!(action, "show" | "hide") {
            if let Some(state) = active_players().lock().map_err(err)?.get(&(id as u32)) {
                state.active.store(action == "show", Ordering::Relaxed);
            }
        }
        if action == "preview" {
            let preview = serde_json::from_value::<Preview>(payload["value"].clone())
                .map_err(err)?
                .bounded();
            if let Some(state) = active_players().lock().map_err(err)?.get(&(id as u32)) {
                state.interval.store(preview.interval, Ordering::Relaxed);
            }
            return script(&player, action, &json!(preview));
        }
        script(&player, action, &payload["value"])
    }
}

pub fn open_panel(app: &AppHandle, link: &str) -> Result<(), String> {
    let (url, media, _) = page(link)?;
    let url = scene::web_url(&media.path)
        .filter(scene::public_video_url)
        .unwrap_or(url);
    if let Some(panel) = app.get_webview_window("web-video-panel") {
        panel.navigate(url).map_err(err)?;
        return panel.set_focus().map_err(err);
    }
    WebviewWindowBuilder::new(app, "web-video-panel", WebviewUrl::External(url))
        .title("Web video · Frame")
        .inner_size(960.0, 680.0)
        .on_navigation(scene::public_video_url)
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()
        .map(|_| ())
        .map_err(err)
}

pub fn close_all(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with("web-video-") {
            let _ = window.destroy();
        }
    }
    if let Ok(mut active) = active_players().lock() {
        active.clear();
    }
}
