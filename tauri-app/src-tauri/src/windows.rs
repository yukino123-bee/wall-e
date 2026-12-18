use std::sync::Mutex;
use std::time::Duration;

use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

use crate::orchestrator::Orchestrator;
use crate::platform;
use crate::snip::SnipManager;

pub const TOGGLE_SIZE: f64 = 56.0;

#[derive(Default)]
pub struct ToggleDragState {
    pub anchor: Mutex<Option<(f64, f64, f64, f64)>>, // (cursor_x, cursor_y, win_x_logical, win_y_logical)
}

pub fn pin_window_topmost(win: &WebviewWindow) {
    let _ = win.set_always_on_top(true);
    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        platform::pin_hwnd_topmost(hwnd.0 as isize);
    }
}

pub fn create_toggle_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    let win = WebviewWindowBuilder::new(
        app,
        "toggle",
        WebviewUrl::App("index.html?view=toggle".into()),
    )
    .title("LOQ launcher")
    .inner_size(TOGGLE_SIZE, TOGGLE_SIZE)
    .decorations(false)
    .transparent(true)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .skip_taskbar(true)
    .shadow(false)
    .always_on_top(true)
    .visible(false)
    .build()
    .map_err(|e| e.to_string())?;

    if let Ok(Some(mon)) = win.primary_monitor() {
        let scale = mon.scale_factor();
        let wa = mon.work_area();
        let wa_x = wa.position.x as f64 / scale;
        let wa_y = wa.position.y as f64 / scale;
        let wa_w = wa.size.width as f64 / scale;
        let wa_h = wa.size.height as f64 / scale;
        let x = wa_x + wa_w - TOGGLE_SIZE - 24.0;
        let y = wa_y + wa_h - TOGGLE_SIZE - 24.0;
        let _ = win.set_position(LogicalPosition::new(x, y));
    }

    let _ = win.show();
    pin_window_topmost(&win);

    // Keep launcher & visible chat panel above fullscreen windows on Windows without stealing focus
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(1));
        loop {
            interval.tick().await;
            if let Some(t) = app_clone.get_webview_window("toggle") {
                if t.is_visible().unwrap_or(false) {
                    pin_window_topmost(&t);
                }
            }
            if let Some(c) = app_clone.get_webview_window("chat") {
                if c.is_visible().unwrap_or(false) {
                    pin_window_topmost(&c);
                }
            }
        }
    });

    Ok(win)
}

pub fn create_chat_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    let orch = app.state::<std::sync::Arc<Orchestrator>>();
    let s = orch.store.get_settings();
    let win = WebviewWindowBuilder::new(
        app,
        "chat",
        WebviewUrl::App("index.html?view=chat".into()),
    )
    .title("LOQ")
    .inner_size(s.chat_width, s.chat_height)
    .decorations(false)
    .transparent(true)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .skip_taskbar(false)
    .shadow(false)
    .always_on_top(true)
    .visible(false)
    .build()
    .map_err(|e| e.to_string())?;

    // Closing the panel hides it instead of quitting so sessions stay alive
    let win_clone = win.clone();
    win.on_window_event(move |ev| {
        if let WindowEvent::CloseRequested { api, .. } = ev {
            api.prevent_close();
            let _ = win_clone.hide();
        }
    });

    Ok(win)
}

pub fn position_chat(app: &AppHandle) {
    let Some(chat) = app.get_webview_window("chat") else {
        return;
    };
    let Some(toggle) = app.get_webview_window("toggle") else {
        return;
    };
    let orch = app.state::<std::sync::Arc<Orchestrator>>();
    let settings = orch.store.get_settings();

    let Ok(t_pos_phys) = toggle.outer_position() else {
        return;
    };
    let Ok(t_size_phys) = toggle.outer_size() else {
        return;
    };
    let mon = toggle
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| toggle.primary_monitor().ok().flatten());
    let Some(mon) = mon else {
        return;
    };
    let scale = mon.scale_factor();
    let wa = mon.work_area();

    let wa_x = wa.position.x as f64 / scale;
    let wa_y = wa.position.y as f64 / scale;
    let wa_w = wa.size.width as f64 / scale;
    let wa_h = wa.size.height as f64 / scale;

    let tb_x = t_pos_phys.x as f64 / scale;
    let tb_y = t_pos_phys.y as f64 / scale;
    let tb_w = t_size_phys.width as f64 / scale;
    let tb_h = t_size_phys.height as f64 / scale;

    let w = settings.chat_width.min((wa_w - 32.0).max(360.0));
    let h = settings.chat_height.min((wa_h - 32.0).max(460.0));
    let gap = 8.0;

    let left_x = tb_x - gap - w;
    let right_x = tb_x + tb_w + gap;
    let (x, y) = if left_x >= wa_x || right_x + w <= wa_x + wa_w {
        let x = if left_x >= wa_x { left_x } else { right_x };
        let y = (tb_y + tb_h - h).clamp(wa_y, (wa_y + wa_h - h).max(wa_y));
        (x, y)
    } else {
        let x = (tb_x + tb_w - w).clamp(wa_x, (wa_x + wa_w - w).max(wa_x));
        let mut y = tb_y - h - gap;
        if y < wa_y {
            y = (tb_y + tb_h + gap).clamp(wa_y, (wa_y + wa_h - h).max(wa_y));
        }
        (x, y)
    };

    let _ = chat.set_size(LogicalSize::new(w, h));
    let _ = chat.set_position(LogicalPosition::new(x.round(), y.round()));
}

pub fn show_chat(app: &AppHandle) {
    let Some(chat) = app.get_webview_window("chat") else {
        return;
    };
    position_chat(app);
    pin_window_topmost(&chat);
    let _ = chat.show();
    let _ = chat.set_focus();
}

pub fn toggle_chat(app: &AppHandle) {
    let Some(chat) = app.get_webview_window("chat") else {
        return;
    };
    if chat.is_visible().unwrap_or(false) {
        let _ = chat.hide();
    } else {
        show_chat(app);
    }
}

pub fn toggle_drag_start(app: &AppHandle, screen_x: f64, screen_y: f64) {
    let Some(toggle) = app.get_webview_window("toggle") else {
        return;
    };
    let scale = toggle.scale_factor().unwrap_or(1.0);
    if let Ok(pos) = toggle.outer_position() {
        let wx = pos.x as f64 / scale;
        let wy = pos.y as f64 / scale;
        *app.state::<ToggleDragState>().anchor.lock().unwrap() = Some((screen_x, screen_y, wx, wy));
    }
}

pub fn toggle_drag_move(app: &AppHandle, screen_x: f64, screen_y: f64) {
    let anchor = *app.state::<ToggleDragState>().anchor.lock().unwrap();
    let Some((sx, sy, wx, wy)) = anchor else {
        return;
    };
    let Some(toggle) = app.get_webview_window("toggle") else {
        return;
    };
    let scale = toggle.scale_factor().unwrap_or(1.0);
    let nx = ((wx + screen_x - sx) * scale).round() as i32;
    let ny = ((wy + screen_y - sy) * scale).round() as i32;
    let _ = toggle.set_position(PhysicalPosition::new(nx, ny));
    if let Some(chat) = app.get_webview_window("chat") {
        if chat.is_visible().unwrap_or(false) {
            position_chat(app);
        }
    }
}

pub fn toggle_drag_end(app: &AppHandle) {
    *app.state::<ToggleDragState>().anchor.lock().unwrap() = None;
}

pub fn show_toggle_menu(app: &AppHandle) -> Result<(), String> {
    let Some(toggle) = app.get_webview_window("toggle") else {
        return Ok(());
    };
    let snip_item = MenuItemBuilder::with_id("menu_snip", "Snip screen")
        .build(app)
        .map_err(|e| e.to_string())?;
    let new_item = MenuItemBuilder::with_id("menu_new", "New chat")
        .build(app)
        .map_err(|e| e.to_string())?;
    let sep = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let quit_item = MenuItemBuilder::with_id("menu_quit", "Quit")
        .build(app)
        .map_err(|e| e.to_string())?;

    let menu = MenuBuilder::new(app)
        .items(&[&snip_item, &new_item, &sep, &quit_item])
        .build()
        .map_err(|e| e.to_string())?;

    let _ = toggle.popup_menu(&menu);
    Ok(())
}

pub fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        "menu_snip" => {
            app.state::<SnipManager>().start_snip(app.clone());
        }
        "menu_new" => {
            let orch = app.state::<std::sync::Arc<Orchestrator>>();
            orch.reset_chat();
            let _ = tauri::Emitter::emit(app, "toggle:working", false);
            let _ = tauri::Emitter::emit(app, "chat:reset", ());
        }
        "menu_quit" => {
            let orch = app.state::<std::sync::Arc<Orchestrator>>();
            orch.kill_cli(true);
            orch.purge_snips(true);
            app.exit(0);
        }
        _ => {}
    }
}
