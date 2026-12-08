use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use std::{
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, ipc::Response};
use webview2_com::{
    CallDevToolsProtocolMethodCompletedHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_STATE_DENY, ICoreWebView2_8,
        ICoreWebView2NavigationCompletedEventArgs2,
    },
    NavigationCompletedEventHandler, PermissionRequestedEventHandler, take_pwstr,
};
use windows_core::{BOOL, HSTRING, Interface, PWSTR};

use crate::{err, input, scene};

static CAPTURING: AtomicBool = AtomicBool::new(false);
static LIVE_ID: Mutex<Option<u32>> = Mutex::new(None);
const LABEL_PREFIX: &str = "website-preview-";

struct PreviewWindow(WebviewWindow);

impl Drop for PreviewWindow {
    fn drop(&mut self) {
        let _ = self.0.destroy();
        CAPTURING.store(false, Ordering::Release);
    }
}

pub async fn capture(app: &AppHandle, link: &str) -> Result<String, String> {
    let url = website_url(link)?;
    if CAPTURING.swap(true, Ordering::AcqRel) {
        return Err("A website preview is already loading.".into());
    }
    let window = create_window(app, format!("{LABEL_PREFIX}{}", uuid::Uuid::new_v4()));
    let window = match window {
        Ok(window) => PreviewWindow(window),
        Err(error) => {
            CAPTURING.store(false, Ordering::Release);
            return Err(error);
        }
    };
    load_page(&window.0, url).await?;
    capture_page(&window.0).await
}

fn website_url(link: &str) -> Result<url::Url, String> {
    scene::web_url(link)
        .filter(scene::public_video_url)
        .ok_or_else(|| "Choose a public HTTPS website.".into())
}

fn create_window(app: &AppHandle, label: String) -> Result<WebviewWindow, String> {
    let window = WebviewWindowBuilder::new(
        app,
        label,
        WebviewUrl::External(url::Url::parse("about:blank").expect("valid blank URL")),
    )
    .inner_size(960.0, 540.0)
    .visible(false)
    .focused(false)
    .skip_taskbar(true)
    .decorations(false)
    .incognito(true)
    .on_navigation(|url| url.as_str() == "about:blank" || scene::public_video_url(url))
    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
    .on_download(|_, _| false)
    .build()
    .map_err(err)?;
    if app.get_webview_window("main").is_none() {
        let _ = window.destroy();
        return Err("The Frame canvas was closed.".into());
    }
    Ok(window)
}

fn live_label(id: u32) -> String {
    format!("{LABEL_PREFIX}live-{id}")
}

fn live_id(payload: &Value) -> Result<u32, String> {
    payload["id"]
        .as_u64()
        .and_then(|id| id.try_into().ok())
        .ok_or_else(|| "Invalid website preview ID.".into())
}

pub async fn open_live(app: &AppHandle, payload: &Value) -> Result<(), String> {
    let id = live_id(payload)?;
    let url = website_url(input(payload, "link"))?;
    {
        let mut active = LIVE_ID.lock().map_err(err)?;
        if active.is_some() {
            return Err("A website is already open in the canvas.".into());
        }
        *active = Some(id);
    }
    let result = async {
        let window = create_window(app, live_label(id))?;
        load_page(&window, url).await
    }
    .await;
    if result.is_err() {
        let _ = close_live(app, id);
    }
    result
}

fn close_live(app: &AppHandle, id: u32) -> Result<(), String> {
    let mut active = LIVE_ID.lock().map_err(err)?;
    if *active != Some(id) {
        return Ok(());
    }
    if let Some(window) = app.get_webview_window(&live_label(id)) {
        window.destroy().map_err(err)?;
    }
    *active = None;
    Ok(())
}

pub async fn live_frame(app: &AppHandle, id: u32) -> Result<Response, String> {
    let window = app
        .get_webview_window(&live_label(id))
        .ok_or("The preview was closed.")?;
    let image = STANDARD.decode(capture_page(&window).await?).map_err(err)?;
    Ok(Response::new(image))
}

pub async fn control_live(app: &AppHandle, payload: &Value) -> Result<(), String> {
    let id = live_id(payload)?;
    let action = input(payload, "type");
    if action == "close" {
        return close_live(app, id);
    }
    let window = app
        .get_webview_window(&live_label(id))
        .ok_or("The preview was closed.")?;
    if matches!(action, "resume" | "pause") {
        let visible = action == "resume";
        return window
            .with_webview(move |view| unsafe {
                let _ = view.controller().SetIsVisible(visible);
            })
            .map_err(err);
    }
    let method = match action {
        "mouse" => "Input.dispatchMouseEvent",
        "key" => "Input.dispatchKeyEvent",
        _ => return Err("Unknown website preview action.".into()),
    };
    let parameters = payload["value"].to_string();
    if parameters.len() > 4096 {
        return Err("Website input is too long.".into());
    }
    devtools(&window, method, &parameters).await.map(|_| ())
}

pub fn close_all(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(LABEL_PREFIX) {
            let _ = window.destroy();
        }
    }
    if let Ok(mut active) = LIVE_ID.lock() {
        *active = None;
    }
}

async fn load_page(window: &WebviewWindow, url: url::Url) -> Result<(), String> {
    let (send, receive) = mpsc::sync_channel(1);
    window
        .with_webview(move |view| {
            let setup = || unsafe {
                let core = view.controller().CoreWebView2()?;
                let settings = core.Settings()?;
                settings.SetIsWebMessageEnabled(false)?;
                settings.SetAreHostObjectsAllowed(false)?;
                settings.SetAreDefaultScriptDialogsEnabled(false)?;
                core.cast::<ICoreWebView2_8>()?.SetIsMuted(true)?;
                core.add_PermissionRequested(
                    &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                        if let Some(args) = args {
                            args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                        }
                        Ok(())
                    })),
                    &mut 0,
                )?;
                let loaded = send.clone();
                core.add_NavigationCompleted(
                    &NavigationCompletedEventHandler::create(Box::new(move |webview, args| {
                        let (Some(webview), Some(args)) = (webview, args) else {
                            return Ok(());
                        };
                        let mut source = PWSTR::null();
                        webview.Source(&mut source)?;
                        let source = take_pwstr(source);
                        if source == "about:blank" {
                            return Ok(());
                        }
                        let mut success = BOOL(0);
                        args.IsSuccess(&mut success)?;
                        let mut status = 0;
                        if let Ok(http) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>()
                        {
                            let _ = http.HttpStatusCode(&mut status);
                        }
                        let _ = loaded.try_send(
                            success.as_bool()
                                && status < 400
                                && scene::web_url(&source)
                                    .as_ref()
                                    .is_some_and(scene::public_video_url),
                        );
                        Ok(())
                    })),
                    &mut 0,
                )?;
                view.controller().SetIsVisible(true)?;
                core.Navigate(&HSTRING::from(url.as_str()))
            };
            if setup().is_err() {
                let _ = send.try_send(false);
            }
        })
        .map_err(err)?;
    tauri::async_runtime::spawn_blocking(move || {
        if receive.recv_timeout(Duration::from_secs(8)) != Ok(true) {
            return Err("The website did not load.".into());
        }
        // Give styles and content added at load a chance to paint.
        std::thread::sleep(Duration::from_millis(450));
        Ok(())
    })
    .await
    .map_err(err)?
}

async fn capture_page(window: &WebviewWindow) -> Result<String, String> {
    let result = devtools(
        window,
        "Page.captureScreenshot",
        r#"{"format":"jpeg","quality":72}"#,
    )
    .await?;
    let response: Value = serde_json::from_str(&result).map_err(err)?;
    response["data"]
        .as_str()
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "The website preview could not be captured.".into())
}

async fn devtools(
    window: &WebviewWindow,
    method: &str,
    parameters: &str,
) -> Result<String, String> {
    let method = HSTRING::from(method);
    let parameters = HSTRING::from(parameters);
    let (send, receive) = mpsc::sync_channel(1);
    window
        .with_webview(move |view| unsafe {
            let result = view.controller().CoreWebView2().and_then(|core| {
                let captured = send.clone();
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |status, text| {
                        let _ = captured.try_send(status.map_err(err).and_then(|_| {
                            if text.len() > 1_000_000 {
                                return Err("Website preview response is too large.".into());
                            }
                            Ok(text)
                        }));
                        Ok(())
                    },
                ));
                core.CallDevToolsProtocolMethod(&method, &parameters, &handler)
            });
            if let Err(error) = result {
                let _ = send.try_send(Err(err(error)));
            }
        })
        .map_err(err)?;
    tauri::async_runtime::spawn_blocking(move || {
        receive.recv_timeout(Duration::from_secs(4)).map_err(err)?
    })
    .await
    .map_err(err)?
}
