//! 运行状态探测：枚举进程名 + 窗口 AUMID + 解析快捷方式目标/其 AUMID，用于 Dock 的运行中圆点。
//!
//! 匹配策略（窗口进程/窗口 AUMID 双轨匹配）：
//! - 只统计**拥有可见顶层窗口**的进程，避免后台服务/更新器误亮圆点
//! - 同时收集每个窗口的 AppUserModelID（UWP/商店应用唯一标识），覆盖 exe 名匹配不到的场景
//! - .lnk 通过 Shell COM 解析真实目标 exe 名 + 其 AppUserModelID（从 IPropertyStore 读 PKEY_AppUserModel_ID）
//! - 非 .lnk 直接用自己的文件名比较（无 AUMID）

use std::collections::{BTreeSet, HashMap};
use std::ffi::c_void;
use std::path::Path;

use base64::Engine;
use serde::Serialize;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
use windows::core::{Interface, BOOL, GUID, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, PROPERTYKEY, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC, SelectObject,
    SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, HALFTONE, HGDIOBJ,
    SRCCOPY,
};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED, STGM_READ,
};
use windows::Win32::System::Variant::VT_LPWSTR;
use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowLongW, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, SetForegroundWindow, ShowWindow,
    GWL_EXSTYLE, PW_RENDERFULLCONTENT, SW_RESTORE, WS_EX_TOOLWINDOW,
};

// PKEY_AppUserModel_ID: {9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}, pid=5
const PKEY_APP_USER_MODEL_ID: PROPERTYKEY = PROPERTYKEY {
    fmtid: GUID::from_u128(0x9F4C2855_9F79_4B39_A8D0_E1D42DE1D5F3),
    pid: 5,
};

/// 运行中应用的匹配标识（exe 名 或 AUMID 任一命中即算运行中）
#[derive(Debug, Clone, Serialize, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct RunningApp {
    /// 进程 exe 名（小写、去 .exe）
    pub exe_name: String,
    /// 窗口的 AppUserModelID（UWP/商店应用唯一标识，可能为空）
    pub aumid: Option<String>,
}

/// 快捷方式（或普通项）的目标匹配标识
#[derive(Debug, Clone, Serialize, Default)]
pub struct ShortcutTarget {
    /// 目标 exe 名（小写、去 .exe）；非 exe 项为空
    pub exe_name: String,
    /// 快捷方式关联的 AppUserModelID（可能为空）
    pub aumid: Option<String>,
}

/// 统一成小写、去掉 .exe 的进程名（便于与快捷方式目标比较）
pub fn normalize_exe_name(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    lower.strip_suffix(".exe").unwrap_or(&lower).to_string()
}

/// 从 PROPVARIANT 中读取 VT_LPWSTR 类型的字符串；非字符串或 VT_EMPTY/VT_NULL 返回 None
unsafe fn propvar_to_string(propvar: &PROPVARIANT) -> Option<String> {
    let vt = propvar.Anonymous.Anonymous.vt;
    if vt == VT_LPWSTR {
        let pwsz = propvar.Anonymous.Anonymous.Anonymous.pwszVal;
        if !pwsz.is_null() {
            let len = (0..).find(|&i| *pwsz.0.add(i) == 0).unwrap_or(0);
            let s = String::from_utf16_lossy(std::slice::from_raw_parts(pwsz.0, len));
            if !s.is_empty() {
                return Some(s);
            }
        }
    }
    None
}

/// 从 IPropertyStore 中读取指定 key 的字符串属性（通用辅助）
unsafe fn read_store_string(store: &IPropertyStore, key: &PROPERTYKEY) -> Option<String> {
    let propvar = store.GetValue(key).ok()?;
    propvar_to_string(&propvar)
}

/// 获取指定窗口的 AppUserModelID（通过 SHGetPropertyStoreForWindow + IPropertyStore 读 PKEY_AppUserModel_ID）
unsafe fn get_hwnd_aumid(hwnd: HWND) -> Option<String> {
    let store: IPropertyStore = SHGetPropertyStoreForWindow(hwnd).ok()?;
    read_store_string(&store, &PKEY_APP_USER_MODEL_ID)
}

/// 是否为“应用窗口”：可见、非工具窗、非 UWP 挂起/云母化窗口、有非零尺寸
unsafe fn is_app_window(hwnd: HWND) -> bool {
    if !IsWindowVisible(hwnd).as_bool() {
        return false;
    }
    if GetWindowLongW(hwnd, GWL_EXSTYLE) & (WS_EX_TOOLWINDOW.0 as i32) != 0 {
        return false;
    }
    // UWP 等应用会保留不可见的“云母化/挂起”窗口，需排除
    let mut cloaked: u32 = 0;
    let cloaked_ok = DwmGetWindowAttribute(
        hwnd,
        DWMWA_CLOAKED,
        &mut cloaked as *mut _ as *mut _,
        std::mem::size_of::<u32>() as u32,
    )
    .is_ok();
    if cloaked_ok && cloaked != 0 {
        return false;
    }
    let mut rect = RECT::default();
    if GetWindowRect(hwnd, &mut rect).is_err() {
        return false;
    }
    rect.right - rect.left > 0 && rect.bottom - rect.top > 0
}

struct WindowEnumCtx {
    names: HashMap<u32, String>,
    out: BTreeSet<RunningApp>,
}

unsafe extern "system" fn window_enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam.0 as *mut WindowEnumCtx);

    if !is_app_window(hwnd) {
        return BOOL(1);
    }

    let mut pid = 0u32;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid == 0 {
        return BOOL(1);
    }
    if let Some(name) = ctx.names.get(&pid) {
        // 同时收集该窗口的 AUMID（UWP/商店应用会有）
        let aumid = get_hwnd_aumid(hwnd);
        ctx.out.insert(RunningApp {
            exe_name: name.clone(),
            aumid,
        });
    }
    BOOL(1)
}

/// 当前拥有可见窗口的运行中应用集合（含 exe 名 + AUMID 双轨标识）
#[tauri::command]
pub fn running_window_apps() -> Vec<RunningApp> {
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let names: HashMap<u32, String> = sys
        .processes()
        .iter()
        .map(|(pid, p)| {
            (
                pid.as_u32(),
                normalize_exe_name(&p.name().to_string_lossy()),
            )
        })
        .filter(|(_, n)| !n.is_empty())
        .collect();

    let mut ctx = WindowEnumCtx {
        names,
        out: BTreeSet::new(),
    };
    unsafe {
        let _ = EnumWindows(Some(window_enum_proc), LPARAM(&mut ctx as *mut _ as isize));
    }
    ctx.out.into_iter().collect()
}

// ---- 窗口列表 / 缩略图（Dock 悬停预览） ----

/// 某个应用的可见顶层窗口
#[derive(Debug, Clone, Serialize)]
pub struct WindowInfo {
    /// 窗口句柄（i64 传输，前端原样回传）
    pub hwnd: i64,
    /// 窗口标题
    pub title: String,
}

/// 窗口缩略图（base64 PNG，前端直接作为 img src）
#[derive(Debug, Clone, Serialize)]
pub struct WindowThumb {
    pub width: u32,
    pub height: u32,
    pub png: String,
}

/// 缩略图目标宽度上限（宽超过时等比缩小）
const THUMB_MAX_WIDTH: u32 = 320;

/// 等比缩放到宽度不超过 max_w（纯函数，便于单测）
pub fn fit_size(w: u32, h: u32, max_w: u32) -> (u32, u32) {
    if w == 0 || h == 0 || max_w == 0 {
        return (0, 0);
    }
    if w <= max_w {
        return (w, h);
    }
    let scaled = ((h as u64 * max_w as u64) / w as u64).max(1) as u32;
    (max_w, scaled)
}

unsafe fn window_title(hwnd: HWND) -> String {
    let len = GetWindowTextLengthW(hwnd);
    if len <= 0 {
        return String::new();
    }
    let mut buf = vec![0u16; len as usize + 1];
    let n = GetWindowTextW(hwnd, &mut buf);
    if n <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..n as usize])
}

struct WindowListCtx {
    exe: String,
    aumid: Option<String>,
    names: HashMap<u32, String>,
    out: Vec<WindowInfo>,
}

unsafe extern "system" fn window_list_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam.0 as *mut WindowListCtx);

    if !is_app_window(hwnd) {
        return BOOL(1);
    }
    let mut pid = 0u32;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid == 0 {
        return BOOL(1);
    }

    // 双轨匹配：进程 exe 名 或 窗口 AUMID（UWP 的窗口进程常是 ApplicationFrameHost）
    let exe_match = ctx
        .names
        .get(&pid)
        .is_some_and(|n| !ctx.exe.is_empty() && *n == ctx.exe);
    let aumid_match = ctx
        .aumid
        .as_ref()
        .is_some_and(|a| get_hwnd_aumid(hwnd).as_deref() == Some(a.as_str()));
    if !exe_match && !aumid_match {
        return BOOL(1);
    }

    let title = window_title(hwnd);
    if title.trim().is_empty() {
        return BOOL(1);
    }
    ctx.out.push(WindowInfo {
        hwnd: hwnd.0 as isize as i64,
        title,
    });
    BOOL(1)
}

/// 指定应用（exe 名或 AUMID）当前的可见窗口列表（z-order，最前优先）
#[tauri::command]
pub fn window_list(exe_name: String, aumid: Option<String>) -> Vec<WindowInfo> {
    let exe = normalize_exe_name(&exe_name);
    let aumid = aumid.filter(|a| !a.is_empty());
    if exe.is_empty() && aumid.is_none() {
        return Vec::new();
    }

    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let names: HashMap<u32, String> = sys
        .processes()
        .iter()
        .map(|(pid, p)| {
            (
                pid.as_u32(),
                normalize_exe_name(&p.name().to_string_lossy()),
            )
        })
        .filter(|(_, n)| !n.is_empty())
        .collect();

    let mut ctx = WindowListCtx {
        exe,
        aumid,
        names,
        out: Vec::new(),
    };
    unsafe {
        let _ = EnumWindows(Some(window_list_proc), LPARAM(&mut ctx as *mut _ as isize));
    }
    ctx.out
}

/// 创建 32bpp bottom-up DIB 的 BITMAPINFO（与 container_icon 保持一致：GDI 绘制不支持 top-down）
fn make_bmi(w: u32, h: u32) -> BITMAPINFO {
    BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w as i32,
            biHeight: h as i32,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: 0, // BI_RGB
            ..Default::default()
        },
        bmiColors: [Default::default(); 1],
    }
}

/// bottom-up BGRA DIB → top-down RGBA（行翻转 + 强制不透明）
unsafe fn dib_to_rgba(bits: *const u8, w: u32, h: u32) -> Vec<u8> {
    let row = w as usize * 4;
    let raw = std::slice::from_raw_parts(bits, row * h as usize);
    let mut rgba = Vec::with_capacity(row * h as usize);
    for y in (0..h as usize).rev() {
        let start = y * row;
        for px in raw[start..start + row].as_chunks::<4>().0 {
            rgba.extend_from_slice(&[px[2], px[1], px[0], 255]);
        }
    }
    rgba
}

/// 抓取窗口画面并等比缩放到 THUMB_MAX_WIDTH 宽，返回 (宽, 高, RGBA)
unsafe fn capture_window(hwnd: HWND) -> Option<(u32, u32, Vec<u8>)> {
    if !IsWindow(Some(hwnd)).as_bool() {
        return None;
    }
    let mut rect = RECT::default();
    if GetWindowRect(hwnd, &mut rect).is_err() {
        return None;
    }
    let w = (rect.right - rect.left).max(1) as u32;
    let h = (rect.bottom - rect.top).max(1) as u32;
    let (tw, th) = fit_size(w, h, THUMB_MAX_WIDTH);
    if tw == 0 || th == 0 {
        return None;
    }

    let screen = GetDC(None);
    if screen.is_invalid() {
        return None;
    }

    // 源画布：窗口原始尺寸，PrintWindow 直接画到这里
    let src_dc = CreateCompatibleDC(Some(screen));
    let mut src_bits: *mut c_void = std::ptr::null_mut();
    let src_bmp = match CreateDIBSection(
        Some(screen),
        &make_bmi(w, h),
        DIB_RGB_COLORS,
        &mut src_bits,
        None,
        0,
    ) {
        Ok(b) => b,
        Err(_) => {
            let _ = DeleteDC(src_dc);
            ReleaseDC(None, screen);
            return None;
        }
    };
    let old_src = SelectObject(src_dc, HGDIOBJ(src_bmp.0));

    // 目标画布：缩略图尺寸，HALFTONE 拉伸保证清晰度
    let dst_dc = CreateCompatibleDC(Some(screen));
    let mut dst_bits: *mut c_void = std::ptr::null_mut();
    let dst_bmp = match CreateDIBSection(
        Some(screen),
        &make_bmi(tw, th),
        DIB_RGB_COLORS,
        &mut dst_bits,
        None,
        0,
    ) {
        Ok(b) => b,
        Err(_) => {
            SelectObject(src_dc, old_src);
            let _ = DeleteObject(HGDIOBJ(src_bmp.0));
            let _ = DeleteDC(src_dc);
            ReleaseDC(None, screen);
            return None;
        }
    };
    let old_dst = SelectObject(dst_dc, HGDIOBJ(dst_bmp.0));

    // PW_RENDERFULLCONTENT：抓 DWM 合成后的内容（含硬件加速窗口）
    let _ = PrintWindow(hwnd, src_dc, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT));
    SetStretchBltMode(dst_dc, HALFTONE);
    let _ = StretchBlt(
        dst_dc,
        0,
        0,
        tw as i32,
        th as i32,
        Some(src_dc),
        0,
        0,
        w as i32,
        h as i32,
        SRCCOPY,
    );

    let rgba = dib_to_rgba(dst_bits as *const u8, tw, th);

    SelectObject(dst_dc, old_dst);
    let _ = DeleteObject(HGDIOBJ(dst_bmp.0));
    let _ = DeleteDC(dst_dc);
    SelectObject(src_dc, old_src);
    let _ = DeleteObject(HGDIOBJ(src_bmp.0));
    let _ = DeleteDC(src_dc);
    ReleaseDC(None, screen);

    Some((tw, th, rgba))
}

/// 窗口缩略图（base64 PNG）；窗口失效或抓取失败返回 None。
/// 声明为 async：抓图 + PNG 编码较重，放到异步线程池执行，避免阻塞 UI 线程。
#[tauri::command]
pub async fn window_thumbnail(hwnd: i64) -> Option<WindowThumb> {
    unsafe {
        let h = HWND(hwnd as isize as *mut c_void);
        let (width, height, rgba) = capture_window(h)?;
        let img = image::RgbaImage::from_raw(width, height, rgba)?;
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Png).ok()?;
        Some(WindowThumb {
            width,
            height,
            png: base64::engine::general_purpose::STANDARD.encode(out.into_inner()),
        })
    }
}

/// 激活指定窗口：最小化先还原，再置前
#[tauri::command]
pub fn activate_window(hwnd: i64) {
    unsafe {
        let h = HWND(hwnd as isize as *mut c_void);
        if !IsWindow(Some(h)).as_bool() {
            return;
        }
        if IsIconic(h).as_bool() {
            let _ = ShowWindow(h, SW_RESTORE);
        }
        let _ = SetForegroundWindow(h);
    }
}

/// 快捷方式目标匹配标识（exe 名 + AUMID）；非 .lnk 只返回自身文件名
#[tauri::command]
pub fn shortcut_target_name(path: String) -> Result<ShortcutTarget, String> {
    let p = Path::new(&path);
    let is_link = p
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("lnk"));

    if is_link {
        let (target, aumid) = resolve_lnk(&path).unwrap_or_else(|e| {
            log::warn!("resolve lnk failed: {path}: {e}");
            (path.clone(), None)
        });
        let exe_name = Path::new(&target)
            .file_name()
            .map(|n| normalize_exe_name(&n.to_string_lossy()))
            .unwrap_or_default();
        Ok(ShortcutTarget { exe_name, aumid })
    } else {
        let exe_name = p
            .file_name()
            .map(|n| normalize_exe_name(&n.to_string_lossy()))
            .unwrap_or_default();
        Ok(ShortcutTarget {
            exe_name,
            aumid: None,
        })
    }
}

/// 解析 .lnk 的（目标路径, AUMID）元组（COM 需在命令线程初始化/反初始化）
fn resolve_lnk(path: &str) -> Result<(String, Option<String>), String> {
    unsafe {
        let init = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let initialized = init.is_ok();
        let result = (|| -> windows::core::Result<(String, Option<String>)> {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            let file: IPersistFile = link.cast()?;
            let wide: Vec<u16> = path.encode_utf16().chain([0]).collect();
            file.Load(PCWSTR(wide.as_ptr()), STGM_READ)?;

            let mut buf = [0u16; 1024];
            link.GetPath(&mut buf, std::ptr::null_mut(), 0)?;
            let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            let target = String::from_utf16_lossy(&buf[..len]);

            // 从 IShellLinkW cast 到 IPropertyStore 读 PKEY_AppUserModel_ID
            let aumid = link
                .cast::<IPropertyStore>()
                .ok()
                .and_then(|store| read_store_string(&store, &PKEY_APP_USER_MODEL_ID));

            Ok((target, aumid))
        })();
        if initialized {
            CoUninitialize();
        }
        result.map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::{dib_to_rgba, fit_size, make_bmi, normalize_exe_name, BITMAPINFOHEADER};

    #[test]
    fn normalize_strips_exe_and_lowercases() {
        assert_eq!(normalize_exe_name("Chrome.EXE"), "chrome");
        assert_eq!(normalize_exe_name("WeChat.exe"), "wechat");
        assert_eq!(normalize_exe_name("Code"), "code");
        assert_eq!(normalize_exe_name(""), "");
    }

    #[test]
    fn fit_size_scales_down_proportionally() {
        assert_eq!(fit_size(1920, 1080, 320), (320, 180));
        assert_eq!(fit_size(640, 480, 320), (320, 240));
        assert_eq!(fit_size(3000, 100, 320), (320, 10));
        // 极扁窗口缩小后高度至少 1px
        assert_eq!(fit_size(5000, 1, 320), (320, 1));
    }

    #[test]
    fn fit_size_keeps_small_windows() {
        assert_eq!(fit_size(100, 50, 320), (100, 50));
        assert_eq!(fit_size(320, 240, 320), (320, 240));
    }

    #[test]
    fn fit_size_handles_degenerate_input() {
        assert_eq!(fit_size(0, 100, 320), (0, 0));
        assert_eq!(fit_size(100, 0, 320), (0, 0));
        assert_eq!(fit_size(100, 100, 0), (0, 0));
    }

    #[test]
    fn make_bmi_describes_32bpp_bottom_up() {
        let bmi = make_bmi(320, 180);
        assert_eq!(bmi.bmiHeader.biWidth, 320);
        // 正高度 = bottom-up（与 container_icon 的经验一致）
        assert_eq!(bmi.bmiHeader.biHeight, 180);
        assert_eq!(bmi.bmiHeader.biPlanes, 1);
        assert_eq!(bmi.bmiHeader.biBitCount, 32);
        assert_eq!(bmi.bmiHeader.biCompression, 0); // BI_RGB
        assert_eq!(
            bmi.bmiHeader.biSize as usize,
            std::mem::size_of::<BITMAPINFOHEADER>()
        );
    }

    #[test]
    fn dib_to_rgba_flips_rows_and_swaps_channels() {
        // 2x2 bottom-up BGRA：内存首行对应画面最底行
        let bgra: [u8; 16] = [
            1, 2, 3, 0, // 底行左：B G R A(忽略)
            4, 5, 6, 9, // 底行右
            7, 8, 9, 0, // 顶行左
            10, 11, 12, 0, // 顶行右
        ];
        let rgba = unsafe { dib_to_rgba(bgra.as_ptr(), 2, 2) };
        assert_eq!(
            rgba,
            vec![
                9, 8, 7, 255, // 顶行左
                12, 11, 10, 255, // 顶行右
                3, 2, 1, 255, // 底行左
                6, 5, 4, 255, // 底行右
            ]
        );
    }
}
