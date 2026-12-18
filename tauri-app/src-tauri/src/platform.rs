use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const WINDOWS_PATH_REFRESH: Duration = Duration::from_secs(30);

static PATH_CACHE: Lazy<Mutex<Option<(Instant, Vec<String>)>>> = Lazy::new(|| Mutex::new(None));

#[cfg(windows)]
mod win32 {
    use std::io;
    use std::ptr::null_mut;

    pub const HKEY_CURRENT_USER: isize = 0x8000_0001_u32 as i32 as isize;
    pub const HKEY_LOCAL_MACHINE: isize = 0x8000_0002_u32 as i32 as isize;
    const STRING_TYPES: u32 = 0x0000_0002 | 0x0000_0004;
    const FILE_NOT_FOUND: i32 = 2;
    const MORE_DATA: i32 = 234;

    pub const HWND_TOPMOST: isize = -1;
    pub const SWP_NOSIZE: u32 = 0x0001;
    pub const SWP_NOMOVE: u32 = 0x0002;
    pub const SWP_NOACTIVATE: u32 = 0x0010;
    pub const MONITOR_DEFAULTTONEAREST: u32 = 2;
    pub const SRCCOPY: u32 = 0x00CC_0020;
    pub const CAPTUREBLT: u32 = 0x4000_0000;
    pub const BI_RGB: u32 = 0;
    pub const DIB_RGB_COLORS: u32 = 0;
    pub const CF_DIB: u32 = 8;
    pub const CF_DIBV5: u32 = 17;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct Point {
        pub x: i32,
        pub y: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default, Debug)]
    pub struct Rect {
        pub left: i32,
        pub top: i32,
        pub right: i32,
        pub bottom: i32,
    }

    #[repr(C)]
    pub struct MonitorInfo {
        pub cb_size: u32,
        pub rc_monitor: Rect,
        pub rc_work: Rect,
        pub dw_flags: u32,
    }

    #[repr(C)]
    pub struct BitmapInfoHeader {
        pub bi_size: u32,
        pub bi_width: i32,
        pub bi_height: i32,
        pub bi_planes: u16,
        pub bi_bit_count: u16,
        pub bi_compression: u32,
        pub bi_size_image: u32,
        pub bi_x_pels_per_meter: i32,
        pub bi_y_pels_per_meter: i32,
        pub bi_clr_used: u32,
        pub bi_clr_important: u32,
    }

    #[repr(C)]
    pub struct BitmapInfo {
        pub bmi_header: BitmapInfoHeader,
        pub bmi_colors: [u32; 3],
    }

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegGetValueW(
            key: isize,
            subkey: *const u16,
            value: *const u16,
            flags: u32,
            value_type: *mut u32,
            data: *mut u16,
            size: *mut u32,
        ) -> i32;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        pub fn SetWindowPos(
            hwnd: isize,
            hwnd_insert_after: isize,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> i32;
        pub fn GetCursorPos(lp_point: *mut Point) -> i32;
        pub fn MonitorFromPoint(pt: Point, dw_flags: u32) -> isize;
        pub fn GetMonitorInfoW(h_monitor: isize, lpmi: *mut MonitorInfo) -> i32;
        pub fn GetDC(hwnd: isize) -> isize;
        pub fn ReleaseDC(hwnd: isize, hdc: isize) -> i32;
        pub fn OpenClipboard(hwnd: isize) -> i32;
        pub fn CloseClipboard() -> i32;
        pub fn IsClipboardFormatAvailable(format: u32) -> i32;
        pub fn GetClipboardData(format: u32) -> isize;
        pub fn RegisterClipboardFormatW(format_name: *const u16) -> u32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        pub fn GlobalLock(hmem: isize) -> *const u8;
        pub fn GlobalUnlock(hmem: isize) -> i32;
        pub fn GlobalSize(hmem: isize) -> usize;
    }

    #[link(name = "gdi32")]
    unsafe extern "system" {
        pub fn CreateCompatibleDC(hdc: isize) -> isize;
        pub fn DeleteDC(hdc: isize) -> i32;
        pub fn CreateCompatibleBitmap(hdc: isize, cx: i32, cy: i32) -> isize;
        pub fn SelectObject(hdc: isize, h: isize) -> isize;
        pub fn DeleteObject(ho: isize) -> i32;
        pub fn BitBlt(
            hdc: isize,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            hdc_src: isize,
            x1: i32,
            y1: i32,
            rop: u32,
        ) -> i32;
        pub fn GetDIBits(
            hdc: isize,
            hbm: isize,
            start: u32,
            c_lines: u32,
            lpv_bits: *mut u8,
            lpbmi: *mut BitmapInfo,
            usage: u32,
        ) -> i32;
    }

    pub fn registry_path(key: isize, subkey: &str) -> io::Result<String> {
        let subkey_w: Vec<u16> = subkey.encode_utf16().chain([0]).collect();
        let name = [80_u16, 97, 116, 104, 0];
        let mut size = 0_u32;
        let mut buffer: Vec<u16> = Vec::new();
        loop {
            let data = if buffer.is_empty() {
                null_mut()
            } else {
                buffer.as_mut_ptr()
            };
            let status = unsafe {
                RegGetValueW(
                    key,
                    subkey_w.as_ptr(),
                    name.as_ptr(),
                    STRING_TYPES,
                    null_mut(),
                    data,
                    &mut size,
                )
            };
            match status {
                FILE_NOT_FOUND => return Ok(String::new()),
                MORE_DATA => {}
                0 if buffer.is_empty() && size > 0 => {}
                0 => {
                    let value = buffer.split(|&u| u == 0).next().unwrap_or_default();
                    return Ok(String::from_utf16_lossy(value));
                }
                code => return Err(io::Error::from_raw_os_error(code)),
            }
            buffer.resize((size as usize).div_ceil(2), 0);
            size = (buffer.len() * 2) as u32;
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct PhysicalRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[cfg(windows)]
pub fn pin_hwnd_topmost(hwnd: isize) {
    unsafe {
        win32::SetWindowPos(
            hwnd,
            win32::HWND_TOPMOST,
            0,
            0,
            0,
            0,
            win32::SWP_NOMOVE | win32::SWP_NOSIZE | win32::SWP_NOACTIVATE,
        );
    }
}

#[cfg(not(windows))]
pub fn pin_hwnd_topmost(_hwnd: isize) {}

#[cfg(windows)]
pub fn cursor_monitor_rect() -> Result<PhysicalRect, String> {
    let mut pt = win32::Point::default();
    if unsafe { win32::GetCursorPos(&mut pt) } == 0 {
        return Err("GetCursorPos failed".into());
    }
    let hmon = unsafe { win32::MonitorFromPoint(pt, win32::MONITOR_DEFAULTTONEAREST) };
    if hmon == 0 {
        return Err("MonitorFromPoint returned null".into());
    }
    let mut info = win32::MonitorInfo {
        cb_size: std::mem::size_of::<win32::MonitorInfo>() as u32,
        rc_monitor: win32::Rect::default(),
        rc_work: win32::Rect::default(),
        dw_flags: 0,
    };
    if unsafe { win32::GetMonitorInfoW(hmon, &mut info) } == 0 {
        return Err("GetMonitorInfoW failed".into());
    }
    let r = info.rc_monitor;
    let w = (r.right - r.left).max(1) as u32;
    let h = (r.bottom - r.top).max(1) as u32;
    Ok(PhysicalRect {
        x: r.left,
        y: r.top,
        width: w,
        height: h,
    })
}

#[cfg(windows)]
pub fn capture_rect_rgba(rect: PhysicalRect) -> Result<Vec<u8>, String> {
    let w = rect.width as i32;
    let h = rect.height as i32;
    if w <= 0 || h <= 0 {
        return Err("Invalid capture dimensions".into());
    }
    unsafe {
        let hdc_screen = win32::GetDC(0);
        if hdc_screen == 0 {
            return Err("GetDC failed".into());
        }
        let hdc_mem = win32::CreateCompatibleDC(hdc_screen);
        if hdc_mem == 0 {
            win32::ReleaseDC(0, hdc_screen);
            return Err("CreateCompatibleDC failed".into());
        }
        let hbm = win32::CreateCompatibleBitmap(hdc_screen, w, h);
        if hbm == 0 {
            win32::DeleteDC(hdc_mem);
            win32::ReleaseDC(0, hdc_screen);
            return Err("CreateCompatibleBitmap failed".into());
        }
        let old = win32::SelectObject(hdc_mem, hbm);
        let blt_ok = win32::BitBlt(
            hdc_mem,
            0,
            0,
            w,
            h,
            hdc_screen,
            rect.x,
            rect.y,
            win32::SRCCOPY | win32::CAPTUREBLT,
        );
        let mut bmi = win32::BitmapInfo {
            bmi_header: win32::BitmapInfoHeader {
                bi_size: std::mem::size_of::<win32::BitmapInfoHeader>() as u32,
                bi_width: w,
                bi_height: -h, // top-down DIB
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: win32::BI_RGB,
                bi_size_image: 0,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            bmi_colors: [0; 3],
        };
        let mut buf = vec![0_u8; (w as usize) * (h as usize) * 4];
        let lines = if blt_ok != 0 {
            win32::GetDIBits(
                hdc_mem,
                hbm,
                0,
                rect.height,
                buf.as_mut_ptr(),
                &mut bmi,
                win32::DIB_RGB_COLORS,
            )
        } else {
            0
        };
        win32::SelectObject(hdc_mem, old);
        win32::DeleteObject(hbm);
        win32::DeleteDC(hdc_mem);
        win32::ReleaseDC(0, hdc_screen);

        if blt_ok == 0 || lines == 0 {
            return Err("Screen capture BitBlt/GetDIBits failed".into());
        }
        // Convert BGRA -> RGBA with full alpha
        for px in buf.chunks_exact_mut(4) {
            px.swap(0, 2);
            px[3] = 255;
        }
        Ok(buf)
    }
}

pub enum ClipboardImage {
    PngBytes(Vec<u8>),
    Rgba { width: u32, height: u32, bytes: Vec<u8> },
}

pub fn decode_dib_to_rgba(data: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    if data.len() < 40 {
        return None;
    }
    let header_size = u32::from_le_bytes(data[0..4].try_into().ok()?) as usize;
    if header_size < 40 || data.len() < header_size {
        return None;
    }
    let width = i32::from_le_bytes(data[4..8].try_into().ok()?);
    let height_raw = i32::from_le_bytes(data[8..12].try_into().ok()?);
    let bpp = u16::from_le_bytes(data[14..16].try_into().ok()?);
    let compression = u32::from_le_bytes(data[16..20].try_into().ok()?);
    let clr_used = u32::from_le_bytes(data[32..36].try_into().ok()?) as usize;

    if width <= 0 || height_raw == 0 || (bpp != 24 && bpp != 32) {
        return None;
    }
    if compression != 0 && compression != 3 {
        return None;
    }

    let w = width as usize;
    let h = height_raw.unsigned_abs() as usize;
    let top_down = height_raw < 0;

    let mut pixel_offset = header_size + clr_used * 4;
    // BI_BITFIELDS on BITMAPINFOHEADER (size 40) appends 3 DWORD channel masks
    if header_size == 40 && compression == 3 {
        pixel_offset += 12;
    }
    if pixel_offset >= data.len() {
        return None;
    }
    let pixels = &data[pixel_offset..];
    let bytes_per_px = (bpp / 8) as usize;
    let row_stride = ((w * bytes_per_px) + 3) & !3;
    if pixels.len() < row_stride * h {
        return None;
    }

    let mut out = vec![0u8; w * h * 4];
    for row in 0..h {
        let src_row = if top_down { row } else { h - 1 - row };
        let src = &pixels[src_row * row_stride..src_row * row_stride + w * bytes_per_px];
        let dst = &mut out[row * w * 4..(row + 1) * w * 4];
        for x in 0..w {
            let si = x * bytes_per_px;
            let di = x * 4;
            dst[di] = src[si + 2];     // R
            dst[di + 1] = src[si + 1]; // G
            dst[di + 2] = src[si];     // B
            dst[di + 3] = 255;         // opaque screenshot alpha
        }
    }
    Some((w as u32, h as u32, out))
}

#[cfg(windows)]
pub fn read_clipboard_image() -> Option<ClipboardImage> {
    unsafe {
        let png_name: Vec<u16> = "PNG".encode_utf16().chain([0]).collect();
        let png_fmt = win32::RegisterClipboardFormatW(png_name.as_ptr());

        let has_png = png_fmt != 0 && win32::IsClipboardFormatAvailable(png_fmt) != 0;
        let has_dibv5 = win32::IsClipboardFormatAvailable(win32::CF_DIBV5) != 0;
        let has_dib = win32::IsClipboardFormatAvailable(win32::CF_DIB) != 0;
        if !has_png && !has_dibv5 && !has_dib {
            return None;
        }
        if win32::OpenClipboard(0) == 0 {
            return None;
        }

        let read_format = |fmt: u32| -> Option<Vec<u8>> {
            let h = win32::GetClipboardData(fmt);
            if h == 0 {
                return None;
            }
            let size = win32::GlobalSize(h);
            if size == 0 {
                return None;
            }
            let ptr = win32::GlobalLock(h);
            if ptr.is_null() {
                return None;
            }
            let slice = std::slice::from_raw_parts(ptr, size).to_vec();
            win32::GlobalUnlock(h);
            Some(slice)
        };

        let result = if has_png {
            read_format(png_fmt).map(ClipboardImage::PngBytes)
        } else if has_dibv5 {
            read_format(win32::CF_DIBV5)
                .and_then(|d| decode_dib_to_rgba(&d))
                .map(|(width, height, bytes)| ClipboardImage::Rgba { width, height, bytes })
        } else {
            None
        }
        .or_else(|| {
            if has_dib {
                read_format(win32::CF_DIB)
                    .and_then(|d| decode_dib_to_rgba(&d))
                    .map(|(width, height, bytes)| ClipboardImage::Rgba { width, height, bytes })
            } else {
                None
            }
        });

        win32::CloseClipboard();
        result
    }
}

#[cfg(not(windows))]
pub fn read_clipboard_image() -> Option<ClipboardImage> {
    None
}

pub fn merged_windows_path_dirs(force_refresh: bool) -> Vec<String> {
    let mut guard = PATH_CACHE.lock().unwrap();
    if !force_refresh {
        if let Some((at, dirs)) = guard.as_ref() {
            if at.elapsed() < WINDOWS_PATH_REFRESH {
                return dirs.clone();
            }
        }
    }

    let mut raw_entries: Vec<String> = Vec::new();
    if let Ok(p) = std::env::var("PATH") {
        raw_entries.extend(p.split(';').map(|s| s.to_string()));
    }

    #[cfg(windows)]
    {
        if let Ok(machine) = win32::registry_path(
            win32::HKEY_LOCAL_MACHINE,
            r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
        ) {
            raw_entries.extend(machine.split(';').map(|s| s.to_string()));
        }
        if let Ok(user) = win32::registry_path(win32::HKEY_CURRENT_USER, "Environment") {
            raw_entries.extend(user.split(';').map(|s| s.to_string()));
        }
    }

    if let Some(home) = dirs::home_dir() {
        let local_app = std::env::var("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| home.join("AppData").join("Local"));
        let app_data = std::env::var("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| home.join("AppData").join("Roaming"));
        raw_entries.push(
            local_app
                .join("Programs")
                .join("OpenAI")
                .join("Codex")
                .join("bin")
                .to_string_lossy()
                .to_string(),
        );
        raw_entries.push(
            local_app
                .join("agy")
                .join("bin")
                .to_string_lossy()
                .to_string(),
        );
        raw_entries.push(app_data.join("npm").to_string_lossy().to_string());
    }

    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for entry in raw_entries {
        let clean = entry.trim().trim_matches('"').to_string();
        if clean.is_empty() {
            continue;
        }
        let lower = clean.to_lowercase();
        if seen.contains(&lower) {
            continue;
        }
        if Path::new(&clean).exists() {
            seen.insert(lower);
            out.push(clean);
        }
    }

    // Keep process PATH updated so spawned children see fresh registry paths
    if !out.is_empty() {
        let joined = out.join(";");
        std::env::set_var("PATH", joined);
    }

    *guard = Some((Instant::now(), out.clone()));
    out
}

pub fn command_exists(cmd: &str) -> bool {
    let bare = cmd.trim().trim_matches('"');
    if bare.is_empty() {
        return false;
    }
    if bare.contains('\\') || bare.contains('/') {
        return Path::new(bare).is_file();
    }

    let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
    let mut names = vec![bare.to_string()];
    for ext in pathext.split(';').filter(|s| !s.is_empty()) {
        names.push(format!("{bare}{ext}"));
    }

    let check_dirs = |dirs: &[String]| -> bool {
        for dir in dirs {
            let p = Path::new(dir);
            if names.iter().any(|n| p.join(n).is_file()) {
                return true;
            }
        }
        false
    };

    let dirs = merged_windows_path_dirs(false);
    if check_dirs(&dirs) {
        return true;
    }
    let fresh = merged_windows_path_dirs(true);
    check_dirs(&fresh)
}

pub fn kill_pid_tree(pid: u32) {
    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .spawn();
    }
}

pub fn reveal_path(target: &str) -> Result<(), String> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err("Empty path".into());
    }
    let p = Path::new(trimmed);
    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new("explorer.exe");
        if p.is_file() {
            cmd.arg(format!("/select,{}", trimmed));
        } else {
            cmd.arg(trimmed);
        }
        cmd.spawn().map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = p;
        Err("reveal_path is only implemented on Windows".into())
    }
}

pub fn default_workdir() -> PathBuf {
    if let Ok(v) = std::env::var("AGENT_WORKDIR") {
        if !v.trim().is_empty() {
            return PathBuf::from(v);
        }
    }
    dirs::desktop_dir().unwrap_or_else(|| {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Desktop")
    })
}

pub fn user_data_dir() -> PathBuf {
    // Share Buddy's existing profile directory so settings/DB live cleanly in %APPDATA%\Wall-e 2
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Wall-e 2")
}

pub fn wall_e_root_dir() -> PathBuf {
    if let Ok(v) = std::env::var("WALLE_ROOT_DIR") {
        if !v.trim().is_empty() {
            return PathBuf::from(v);
        }
    }
    // Resolve C:\Users\cagat\Desktop\Buddy\wall-e relative to exe or known home base
    if let Ok(exe) = std::env::current_exe() {
        for ancestor in exe.ancestors() {
            if ancestor.join("skills").is_dir() && ancestor.join("main.js").is_file() {
                return ancestor.to_path_buf();
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        for ancestor in cwd.ancestors() {
            if ancestor.join("skills").is_dir() && ancestor.join("main.js").is_file() {
                return ancestor.to_path_buf();
            }
        }
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Desktop")
        .join("Buddy")
        .join("wall-e")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_cmd_exe_on_windows() {
        assert!(command_exists("cmd"));
        assert!(!command_exists("definitely-not-a-real-binary-xyz-999"));
    }

    #[test]
    fn decodes_32bit_dib_to_rgba() {
        let mut dib = vec![0u8; 40 + 4 * 4]; // 2x2 32-bit bottom-up DIB
        dib[0..4].copy_from_slice(&40u32.to_le_bytes());
        dib[4..8].copy_from_slice(&2i32.to_le_bytes());
        dib[8..12].copy_from_slice(&2i32.to_le_bytes());
        dib[12..14].copy_from_slice(&1u16.to_le_bytes());
        dib[14..16].copy_from_slice(&32u16.to_le_bytes());
        // Bottom row (row 0 in DIB = row 1 in output): BGR=(10, 20, 30)
        dib[40..44].copy_from_slice(&[10, 20, 30, 0]);
        // Top row (row 1 in DIB = row 0 in output): BGR=(1, 2, 3)
        dib[48..52].copy_from_slice(&[1, 2, 3, 0]);

        let (w, h, rgba) = decode_dib_to_rgba(&dib).expect("decode dib");
        assert_eq!((w, h), (2, 2));
        assert_eq!(&rgba[0..4], &[3, 2, 1, 255]);
        assert_eq!(&rgba[8..12], &[30, 20, 10, 255]);
    }

    #[test]
    fn default_workdir_points_to_desktop_when_unset() {
        if std::env::var("AGENT_WORKDIR").ok().filter(|v| !v.trim().is_empty()).is_none() {
            let wd = default_workdir();
            let name = wd.file_name().and_then(|s| s.to_str()).unwrap_or("");
            assert!(name.eq_ignore_ascii_case("Desktop"), "expected Desktop, got {:?}", wd);
        }
    }
}
