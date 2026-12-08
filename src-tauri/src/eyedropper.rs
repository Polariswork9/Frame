use std::{
    cell::Cell,
    ptr::{null, null_mut},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{LPARAM, LRESULT, POINT, WPARAM},
    Graphics::Gdi::{GetDC, GetPixel, ReleaseDC},
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE},
        WindowsAndMessaging::{
            CallNextHookEx, GetMessageW, HC_ACTION, KillTimer, MSG, MSLLHOOKSTRUCT, SetTimer,
            SetWindowsHookExW, UnhookWindowsHookEx, WH_MOUSE_LL, WM_LBUTTONDOWN, WM_LBUTTONUP,
        },
    },
};

static SESSION: Mutex<Option<(Uuid, Arc<AtomicBool>)>> = Mutex::new(None);

#[derive(Clone, Copy, Default)]
struct Click {
    point: Option<POINT>,
    released: bool,
}

thread_local! {
    static CLICK: Cell<Click> = const { Cell::new(Click { point: None, released: false }) };
}

pub async fn pick(id: Uuid) -> Result<Option<String>, String> {
    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let mut session = SESSION.lock().map_err(crate::err)?;
        if session.is_some() {
            return Err("A color picker is already active.".into());
        }
        *session = Some((id, cancelled.clone()));
    }
    let result = tauri::async_runtime::spawn_blocking(move || pick_on_desktop(&cancelled)).await;
    SESSION.lock().map_err(crate::err)?.take();
    result.map_err(crate::err)?
}

pub fn cancel(id: Uuid) {
    if let Ok(session) = SESSION.lock() {
        if let Some((_, cancelled)) = session.as_ref().filter(|(active, _)| *active == id) {
            cancelled.store(true, Ordering::Relaxed);
        }
    }
}

// The click pair is consumed while sampling so a click does not also edit the
// board or activate a control in another app. The hook is removed after one pick.
unsafe extern "system" fn capture_click(code: i32, event: WPARAM, data: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        match event as u32 {
            WM_LBUTTONDOWN => {
                let point = unsafe { (*(data as *const MSLLHOOKSTRUCT)).pt };
                CLICK.with(|state| {
                    state.set(Click {
                        point: Some(point),
                        released: false,
                    })
                });
                return 1;
            }
            WM_LBUTTONUP => {
                let handled = CLICK.with(|state| {
                    let click = state.get();
                    if click.point.is_none() {
                        return false;
                    }
                    state.set(Click {
                        released: true,
                        ..click
                    });
                    true
                });
                if handled {
                    return 1;
                }
            }
            _ => {}
        }
    }
    unsafe { CallNextHookEx(null_mut(), code, event, data) }
}

fn pick_on_desktop(cancelled: &AtomicBool) -> Result<Option<String>, String> {
    CLICK.with(|state| state.set(Click::default()));
    unsafe {
        let hook = SetWindowsHookExW(
            WH_MOUSE_LL,
            Some(capture_click),
            GetModuleHandleW(null()),
            0,
        );
        if hook.is_null() {
            return Err(crate::err(std::io::Error::last_os_error()));
        }
        let timer = SetTimer(null_mut(), 0, 30, None);
        let point = if timer == 0 {
            Err(crate::err(std::io::Error::last_os_error()))
        } else {
            let deadline = Instant::now() + Duration::from_secs(25);
            let mut message = MSG::default();
            let mut point = None;
            while !cancelled.load(Ordering::Relaxed)
                && Instant::now() < deadline
                && GetAsyncKeyState(VK_ESCAPE as i32) >= 0
                && GetMessageW(&mut message, null_mut(), 0, 0) > 0
            {
                let click = CLICK.with(Cell::get);
                if click.released {
                    point = click.point;
                    break;
                }
            }
            KillTimer(null_mut(), timer);
            Ok(point)
        };
        UnhookWindowsHookEx(hook);
        let Some(point) = point? else { return Ok(None) };
        let desktop = GetDC(null_mut());
        if desktop.is_null() {
            return Err("Cannot access the desktop color.".into());
        }
        let value = GetPixel(desktop, point.x, point.y);
        ReleaseDC(null_mut(), desktop);
        if value == u32::MAX {
            return Err("Cannot sample a color at that screen position.".into());
        }
        Ok(Some(format!(
            "#{:02X}{:02X}{:02X}",
            value & 255,
            (value >> 8) & 255,
            (value >> 16) & 255
        )))
    }
}
