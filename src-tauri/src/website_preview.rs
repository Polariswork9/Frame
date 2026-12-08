use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use webview2_com::{
    CallDevToolsProtocolMethodCompletedHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_STATE_DENY, ICoreWebView2_8,
        ICoreWebView2NavigationCompletedEventArgs2,
    },
    NavigationCompletedEventHandler, PermissionRequestedEventHandler, take_pwstr,
};
use windows_core::{BOOL, HSTRING, Interface, PWSTR, w};

use crate::{err, scene};

static CAPTURING: AtomicBool = AtomicBool::new(false);
const LABEL_PREFIX: &str = "website-preview-";

struct PreviewWindow(WebviewWindow);

impl Drop for PreviewWindow {
    fn drop(&mut self) {
        let _ = self.0.destroy();
        CAPTURING.store(false, Ordering::Release);
    }
}

pub async fn capture(app: &AppHandle, link: &str) -> Result<String, String> {
    let url = scene::web_url(link)
        .filter(scene::public_video_url)
        .ok_or("Choose a public HTTPS website.")?;
    if CAPTURING.swap(true, Ordering::AcqRel) {
        return Err("A website preview is already loading.".into());
    }
    let window = WebviewWindowBuilder::new(
        app,
        format!("{LABEL_PREFIX}{}", uuid::Uuid::new_v4()),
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
    .build();
    let window = match window {
        Ok(window) => PreviewWindow(window),
        Err(error) => {
            CAPTURING.store(false, Ordering::Release);
            return Err(err(error));
        }
    };
    if app.get_webview_window("main").is_none() {
        return Err("The Frame canvas was closed.".into());
    }
    load_page(&window.0, url).await?;
    capture_page(&window.0).await
}

pub fn close_all(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(LABEL_PREFIX) {
            let _ = window.destroy();
        }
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
    let (send, receive) = mpsc::sync_channel(1);
    window
        .with_webview(move |view| unsafe {
            let result = view.controller().CoreWebView2().and_then(|core| {
                let captured = send.clone();
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |status, text| {
                        let data = status
                            .ok()
                            .filter(|_| text.len() < 1_000_000)
                            .and_then(|_| {
                                let response =
                                    serde_json::from_str::<serde_json::Value>(&text).ok()?;
                                response["data"]
                                    .as_str()
                                    .filter(|value| !value.is_empty())
                                    .map(str::to_owned)
                            });
                        let _ = captured.try_send(data);
                        Ok(())
                    },
                ));
                core.CallDevToolsProtocolMethod(
                    w!("Page.captureScreenshot"),
                    w!(r#"{"format":"jpeg","quality":72}"#),
                    &handler,
                )
            });
            if result.is_err() {
                let _ = send.try_send(None);
            }
        })
        .map_err(err)?;
    tauri::async_runtime::spawn_blocking(move || {
        receive
            .recv_timeout(Duration::from_secs(4))
            .ok()
            .flatten()
            .ok_or_else(|| "The website preview could not be captured.".into())
    })
    .await
    .map_err(err)?
}
