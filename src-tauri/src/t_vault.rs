//! The main window is the only vault client. No registration with the library,
//! discovery, mobile server or URL/asset handlers.
mod storage;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
    },
    time::{Duration, SystemTime},
};
use storage::{Result, Vault};
use tauri::{Emitter, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use zeroize::Zeroize;

const TIMEOUT: Duration = Duration::from_secs(300);
struct Session {
    id: String,
    epoch: u64,
    active: SystemTime,
    vault: Vault,
}
impl Session {
    fn expired(&self) -> bool {
        self.active.elapsed().map_or(true, |d| d >= TIMEOUT)
    }
}
#[derive(Default)]
struct Inner {
    epoch: AtomicU64,
    session: Mutex<Option<Session>>,
    picking: AtomicBool,
}
#[derive(Clone, Default)]
pub struct VaultState(Arc<Inner>);
impl VaultState {
    fn lock(&self) {
        self.0.epoch.fetch_add(1, SeqCst);
        if let Ok(mut slot) = self.0.session.try_lock() {
            *slot = None;
        }
    }
    fn current(&self, epoch: u64) -> bool {
        self.0.epoch.load(SeqCst) == epoch
    }
}
// The WebView can lose keyboard focus to a child control or a native dialog
// while the app itself is still in the foreground. Never activate a background
// window to restore focus. Check its top-level HWND before revealing anything.
#[cfg(windows)]
fn foreground(hwnd: *mut std::ffi::c_void) -> bool {
    // SAFETY: this Win32 call has no arguments. Only compare the opaque handle.
    !hwnd.is_null()
        && unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() }.0 == hwnd
}
fn main_active(win: &WebviewWindow) -> bool {
    #[cfg(windows)]
    {
        win.hwnd().is_ok_and(|h| foreground(h.0)) && !win.is_minimized().unwrap_or(true)
    }
    #[cfg(not(windows))]
    {
        win.is_focused().unwrap_or(false)
    }
}
pub fn on_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    let s = window.state::<VaultState>();
    match event {
        tauri::WindowEvent::Focused(false) if !s.0.picking.load(SeqCst) => {
            #[cfg(windows)]
            if window.hwnd().is_ok_and(|h| foreground(h.0))
                && !window.is_minimized().unwrap_or(true)
            {
                return;
            }
        }
        tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed => {}
        _ => return,
    }
    s.lock();
    let _ = window.emit("vault-locked", ());
}
pub fn start(app: &tauri::AppHandle) {
    let state = app.state::<VaultState>().inner().clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let needs_check = state.0.session.try_lock().is_ok_and(|slot| slot.is_some());
            if !needs_check || state.0.picking.load(SeqCst) {
                continue;
            }
            let epoch = state.0.epoch.load(SeqCst);
            let active = app
                .get_webview_window("main")
                .is_some_and(|win| main_active(&win));
            if let Ok(mut slot) = state.0.session.try_lock() {
                if !state.current(epoch) || state.0.picking.load(SeqCst) {
                    continue;
                }
                if slot
                    .as_ref()
                    .is_some_and(|s| !active || s.expired() || !state.current(s.epoch))
                {
                    *slot = None;
                    let _ = app.emit_to("main", "vault-locked", ());
                }
            }
        }
    });
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    op: String,
    #[serde(default)]
    token: String,
    #[serde(default)]
    path: PathBuf,
    #[serde(default)]
    password: String,
    #[serde(default)]
    replacement: String,
    #[serde(default)]
    id: String,
    #[serde(default)]
    page: usize,
    #[serde(default)]
    query: String,
}
impl Drop for Request {
    fn drop(&mut self) {
        self.password.zeroize();
        self.replacement.zeroize();
        self.query.zeroize();
        self.token.zeroize();
    }
}
struct Picking<'a>(&'a AtomicBool);
impl Drop for Picking<'_> {
    fn drop(&mut self) {
        self.0.store(false, SeqCst);
    }
}
fn dialog<T>(state: &VaultState, f: impl FnOnce() -> T) -> T {
    state.0.picking.store(true, SeqCst);
    let _guard = Picking(&state.0.picking);
    f()
}
fn checked_window(win: &WebviewWindow) -> Result<()> {
    if win.label() != "main" {
        return Err("locked");
    }
    Ok(())
}
#[tauri::command]
pub fn vault_lock(window: WebviewWindow, state: tauri::State<'_, VaultState>) -> Result<()> {
    checked_window(&window)?;
    state.lock();
    Ok(())
}
fn with_session<T>(
    state: &VaultState,
    epoch: u64,
    token: &str,
    f: impl FnOnce(&mut Session) -> Result<T>,
) -> Result<T> {
    let mut slot = state.0.session.lock().map_err(|_| "locked")?;
    if !state.current(epoch) {
        return Err("locked");
    }
    let s = slot.as_mut().ok_or("locked")?;
    if s.epoch != epoch || s.expired() {
        *slot = None;
        return Err("locked");
    }
    if s.id != token {
        return Err("locked");
    }
    let result = f(s);
    if !state.current(epoch) || s.expired() {
        *slot = None;
        return Err("locked");
    }
    result
}
fn run(win: &WebviewWindow, state: &VaultState, epoch: u64, r: &Request) -> Result<Value> {
    if matches!(r.op.as_str(), "create" | "unlock") {
        let mut slot = state.0.session.lock().map_err(|_| "locked")?;
        if !state.current(epoch) {
            return Err("locked");
        }
        *slot = None;
        let vault = Vault::open(&r.path, &r.password, r.op == "create")?;
        let id = uuid::Uuid::new_v4().to_string();
        let result = json!({"token":id});
        *slot = Some(Session {
            id,
            epoch,
            active: SystemTime::now(),
            vault,
        });
        if !state.current(epoch) {
            *slot = None;
            return Err("locked");
        }
        return Ok(result);
    }
    with_session(state, epoch, &r.token, |s| {
        if r.op == "activity" {
            s.active = SystemTime::now();
            return Ok(Value::Null);
        }
        let v = &mut s.vault;
        match r.op.as_str() {
            "foreground" => Ok(json!(main_active(win))),
            "list" => {
                let q = r.query.trim().to_lowercase();
                let matches: Vec<_> = v
                    .entries()
                    .iter()
                    .rev()
                    .filter(|it| q.is_empty() || it.name.to_lowercase().contains(&q))
                    .collect();
                let len = matches.len();
                let page = r.page.min(len.saturating_sub(1) / 24);
                let items: Vec<_> = matches.into_iter().skip(page * 24).take(24).map(|it| {
                    json!({"id":it.id,"name":it.name,"width":it.width,"height":it.height,"size":it.size})
                }).collect();
                Ok(json!({"items":items,"count":len,"total":v.entries().len(),"page":page}))
            }
            "import" => {
                let Some(paths) = dialog(state, || {
                    win.dialog()
                        .file()
                        .set_parent(win)
                        .set_title("选择要加密复制的照片")
                        .add_filter("照片", &["jpg", "jpeg", "png", "webp"])
                        .blocking_pick_files()
                }) else {
                    return Ok(Value::Null);
                };
                if paths.len() > 200 {
                    return Err("batch");
                }
                let (mut added, mut duplicates, mut skipped) = (0, 0, 0);
                let mut stopped = false;
                for p in paths {
                    if !state.current(epoch) || s.active.elapsed().map_or(true, |d| d >= TIMEOUT) {
                        return Err("locked");
                    }
                    match p
                        .into_path()
                        .map_err(|_| "image")
                        .and_then(|p| v.import(&p))
                    {
                        Ok(()) => added += 1,
                        Err("duplicate") => duplicates += 1,
                        Err("image") => skipped += 1,
                        Err(_) => {
                            stopped = true;
                            break;
                        }
                    }
                }
                Ok(
                    json!({"added":added,"duplicates":duplicates,"skipped":skipped,"stopped":stopped}),
                )
            }
            "export" => {
                let ext = v.entry(&r.id)?.ext.clone();
                let Some(target) = dialog(state, || {
                    win.dialog()
                        .file()
                        .set_parent(win)
                        .set_title("导出未加密原图")
                        .set_file_name(format!("Photo.{}", ext))
                        .add_filter("原图", &[&ext])
                        .blocking_save_file()
                }) else {
                    return Ok(Value::Null);
                };
                if !state.current(epoch) || s.active.elapsed().map_or(true, |d| d >= TIMEOUT) {
                    return Err("locked");
                }
                v.export(&r.id, &target.into_path().map_err(|_| "storage")?)?;
                Ok(json!(true))
            }
            "remove" => {
                v.remove(&r.id)?;
                Ok(Value::Null)
            }
            "change" => {
                v.change_password(&r.password, &r.replacement)?;
                Ok(Value::Null)
            }
            _ => Err("invalid"),
        }
    })
}
#[tauri::command]
pub async fn vault_command(
    window: WebviewWindow,
    state: tauri::State<'_, VaultState>,
    request: Request,
) -> Result<Value> {
    checked_window(&window)?;
    let state = state.inner().clone();
    let epoch = state.0.epoch.load(SeqCst);
    tauri::async_runtime::spawn_blocking(move || run(&window, &state, epoch, &request))
        .await
        .map_err(|_| "storage")?
}
#[tauri::command]
pub async fn vault_preview(
    window: WebviewWindow,
    state: tauri::State<'_, VaultState>,
    token: String,
    id: String,
    thumb: bool,
) -> Result<tauri::ipc::Response> {
    checked_window(&window)?;
    let state = state.inner().clone();
    let epoch = state.0.epoch.load(SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        with_session(&state, epoch, &token, |s| {
            s.vault.preview(&id, thumb).map(tauri::ipc::Response::new)
        })
    })
    .await
    .map_err(|_| "storage")?
}
