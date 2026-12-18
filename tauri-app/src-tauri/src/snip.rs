use std::io::Cursor;
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use image::imageops::FilterType;
use image::{ImageFormat, RgbaImage};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

use crate::platform::{self, PhysicalRect};
use crate::windows;

const MAX_IMAGE_WIDTH: u32 = 1568;
const MIN_SELECTION: f64 = 8.0;

#[derive(Debug, Clone, Deserialize)]
pub struct SelectionRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub vw: f64,
    pub vh: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnipInitPayload {
    pub data_url: String,
}

pub struct SnipContext {
    pub image: RgbaImage,
    pub data_url: String,
    pub restore_chat: bool,
}

pub struct SnipState {
    pub starting: bool,
    pub ctx: Option<SnipContext>,
}

impl Default for SnipState {
    fn default() -> Self {
        Self {
            starting: false,
            ctx: None,
        }
    }
}

pub struct SnipManager {
    inner: Mutex<SnipState>,
}

impl SnipManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(SnipState::default()),
        }
    }

    pub fn current_data_url(&self) -> Option<String> {
        self.inner
            .lock()
            .unwrap()
            .ctx
            .as_ref()
            .map(|c| c.data_url.clone())
    }

    pub fn start_snip(&self, app: AppHandle) {
        {
            let mut st = self.inner.lock().unwrap();
            if st.starting || app.get_webview_window("snip").is_some() {
                return;
            }
            st.starting = true;
        }

        let restore_chat = app
            .get_webview_window("chat")
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);

        if let Some(chat) = app.get_webview_window("chat") {
            let _ = chat.hide();
        }
        if let Some(toggle) = app.get_webview_window("toggle") {
            let _ = toggle.hide();
        }

        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(220)).await;
            let mgr = app_clone.state::<SnipManager>();
            let capture_res = tokio::task::spawn_blocking(capture_cursor_monitor).await;
            match capture_res {
                Ok(Ok((rect, rgba, data_url))) => {
                    {
                        let mut st = mgr.inner.lock().unwrap();
                        st.ctx = Some(SnipContext {
                            image: rgba,
                            data_url: data_url.clone(),
                            restore_chat,
                        });
                    }
                    let builder = WebviewWindowBuilder::new(
                        &app_clone,
                        "snip",
                        WebviewUrl::App("index.html?view=snip".into()),
                    )
                    .title("Snip")
                    .decorations(false)
                    .resizable(false)
                    .minimizable(false)
                    .maximizable(false)
                    .skip_taskbar(true)
                    .always_on_top(true)
                    .shadow(false)
                    .visible(false);

                    match builder.build() {
                        Ok(win) => {
                            let _ = win.set_position(PhysicalPosition::new(rect.x, rect.y));
                            let _ = win.set_size(PhysicalSize::new(rect.width, rect.height));
                            windows::pin_window_topmost(&win);
                            let _ = win.emit("snip:init", SnipInitPayload { data_url });
                        }
                        Err(err) => {
                            mgr.end_snip(&app_clone, Some(false));
                            let _ = app_clone.emit(
                                "chat:event",
                                serde_json::json!({
                                    "type": "error",
                                    "message": format!("Snip failed: {err}")
                                }),
                            );
                        }
                    }
                }
                Ok(Err(err)) => {
                    mgr.end_snip(&app_clone, Some(false));
                    windows::show_chat(&app_clone);
                    let _ = app_clone.emit(
                        "chat:event",
                        serde_json::json!({
                            "type": "error",
                            "message": format!("Snip failed: {err}")
                        }),
                    );
                }
                Err(err) => {
                    mgr.end_snip(&app_clone, Some(false));
                    windows::show_chat(&app_clone);
                    let _ = app_clone.emit(
                        "chat:event",
                        serde_json::json!({
                            "type": "error",
                            "message": format!("Snip task failed: {err}")
                        }),
                    );
                }
            }
        });
    }

    pub fn snip_ready(&self, app: &AppHandle) {
        if let Some(win) = app.get_webview_window("snip") {
            windows::pin_window_topmost(&win);
            let _ = win.show();
            let _ = win.set_focus();
        }
    }

    pub fn finish_snip(&self, app: &AppHandle, rect: SelectionRect) {
        let cropped = {
            let st = self.inner.lock().unwrap();
            let Some(ref ctx) = st.ctx else {
                return;
            };
            crop_selection(&ctx.image, &rect)
        };

        self.end_snip(app, Some(true));
        match cropped {
            Ok(data_url) => {
                let _ = app.emit("chat:snip", data_url);
            }
            Err(err) => {
                let _ = app.emit(
                    "chat:event",
                    serde_json::json!({
                        "type": "error",
                        "message": format!("Snip failed: {err}")
                    }),
                );
            }
        }
    }

    pub fn end_snip(&self, app: &AppHandle, restore_chat_override: Option<bool>) {
        let restore_chat = {
            let mut st = self.inner.lock().unwrap();
            st.starting = false;
            let ctx = st.ctx.take();
            match restore_chat_override {
                Some(v) => v,
                None => ctx.map(|c| c.restore_chat).unwrap_or(false),
            }
        };
        if let Some(win) = app.get_webview_window("snip") {
            let _ = win.destroy();
        }
        if let Some(toggle) = app.get_webview_window("toggle") {
            let _ = toggle.show();
            windows::pin_window_topmost(&toggle);
        }
        if restore_chat {
            windows::show_chat(app);
        }
    }
}

fn encode_png_data_url(img: &RgbaImage) -> Result<String, String> {
    let mut bytes = Cursor::new(Vec::new());
    img.write_to(&mut bytes, ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes.into_inner());
    Ok(format!("data:image/png;base64,{b64}"))
}

#[cfg(windows)]
fn capture_cursor_monitor() -> Result<(PhysicalRect, RgbaImage, String), String> {
    let rect = platform::cursor_monitor_rect()?;
    let rgba_bytes = platform::capture_rect_rgba(rect)?;
    let img = RgbaImage::from_raw(rect.width, rect.height, rgba_bytes)
        .ok_or_else(|| "Failed to build captured RGBA image".to_string())?;
    let data_url = encode_png_data_url(&img)?;
    Ok((rect, img, data_url))
}

#[cfg(not(windows))]
fn capture_cursor_monitor() -> Result<(PhysicalRect, RgbaImage, String), String> {
    Err("Native screen capture is only implemented on Windows".into())
}

pub fn crop_selection(img: &RgbaImage, rect: &SelectionRect) -> Result<String, String> {
    if rect.w < MIN_SELECTION || rect.h < MIN_SELECTION || rect.vw <= 0.0 || rect.vh <= 0.0 {
        return Err("Bad selection.".into());
    }
    let sx = img.width() as f64 / rect.vw;
    let sy = img.height() as f64 / rect.vh;

    let x = (rect.x * sx).round().clamp(0.0, img.width().saturating_sub(1) as f64) as u32;
    let y = (rect.y * sy).round().clamp(0.0, img.height().saturating_sub(1) as f64) as u32;
    let w = (rect.w * sx).round().max(1.0) as u32;
    let h = (rect.h * sy).round().max(1.0) as u32;
    let w = w.min(img.width().saturating_sub(x)).max(1);
    let h = h.min(img.height().saturating_sub(y)).max(1);

    let cropped = image::imageops::crop_imm(img, x, y, w, h).to_image();
    let final_img = resize_if_needed(cropped);
    encode_png_data_url(&final_img)
}

fn resize_if_needed(img: RgbaImage) -> RgbaImage {
    if img.width() > MAX_IMAGE_WIDTH {
        let new_h = ((img.height() as f64) * (MAX_IMAGE_WIDTH as f64 / img.width() as f64))
            .round()
            .max(1.0) as u32;
        image::imageops::resize(&img, MAX_IMAGE_WIDTH, new_h, FilterType::Lanczos3)
    } else {
        img
    }
}

pub fn read_clipboard_png_data_url() -> Option<String> {
    let img = match platform::read_clipboard_image()? {
        platform::ClipboardImage::PngBytes(bytes) => {
            image::load_from_memory(&bytes).ok()?.to_rgba8()
        }
        platform::ClipboardImage::Rgba {
            width,
            height,
            bytes,
        } => RgbaImage::from_raw(width, height, bytes)?,
    };
    let final_img = resize_if_needed(img);
    encode_png_data_url(&final_img).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crops_and_resizes_selection() {
        let img = RgbaImage::new(2000, 1000);
        let rect = SelectionRect {
            x: 0.0,
            y: 0.0,
            w: 1000.0,
            h: 500.0,
            vw: 1000.0,
            vh: 500.0,
        };
        let url = crop_selection(&img, &rect).unwrap();
        assert!(url.starts_with("data:image/png;base64,"));
        let raw = base64::engine::general_purpose::STANDARD
            .decode(url.split_once(',').unwrap().1)
            .unwrap();
        let decoded = image::load_from_memory(&raw).unwrap();
        assert_eq!(decoded.width(), MAX_IMAGE_WIDTH);
    }
}
