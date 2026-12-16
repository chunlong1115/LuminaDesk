//! 顶部信息条 / 悬浮 chrome 层窗口（chrome-0）。
//!
//! 独立顶层透明窗口，覆盖目标显示器工作区，**置顶但免激活**（WS_EX_NOACTIVATE）：
//! 信息条区域正常接收点击且不抢当前应用焦点，其余透明区经窗口区域（SetWindowRgn）
//! 裁剪掉——区域外像素不参与系统命中测试，点击直接落到下方进程。
//! 命中区按窗口 label（chrome-0）在 `utils::hit_test` 中与 widgets-0 隔离。
//!
//! 默认关闭：`topbar.json` 的 enabled=false 时不创建窗口（零常驻开销）；
//! 开启后常驻，关闭时仅隐藏（避免反复销毁/重建 WebView2 触发 userDataDir 占用）。
//!
//! 全屏避让：看门狗每 700ms 采样前台窗口，前台窗口完整覆盖其所在显示器
//! （且不是桌面/任务栏/本进程窗口）时隐藏信息条，退出全屏后免激活恢复。
//! 不安装全局钩子，空闲 CPU 开销为一次 GetForegroundWindow + GetWindowRect。
//!
//! Win32 交互路径不做单测（与 host/attach 同约定），纯判定函数有单测，其余人工 E2E。

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CombineRgn, CreateRectRgn, CreateRectRgnIndirect, DeleteObject, GetMonitorInfoW,
    MonitorFromWindow, ScreenToClient, SetWindowRgn, HGDIOBJ, MONITORINFO,
    MONITOR_DEFAULTTONEAREST, RGN_OR,
};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId,
    IsIconic, IsWindowVisible, SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_EXSTYLE, GWL_STYLE,
    HTTRANSPARENT, HWND_TOPMOST, STYLESTRUCT, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_SHOWWINDOW,
    SW_HIDE, SW_SHOWNOACTIVATE, WM_NCCALCSIZE, WM_NCHITTEST, WM_STYLECHANGED, WM_STYLECHANGING,
    WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};

use crate::commands::topbar::TopBarSettings;
use crate::display::DisplayInfo;
use crate::utils::hit_test;
use crate::window_assembly::{
    borderless_style, call_original, install_subclass, remove_system_frame,
};

/// 浮层窗口 label
pub const CHROME_LABEL: &str = "chrome-0";

/// 全屏自动隐藏开关（topbar.json 同步；看门狗读取）
static AUTO_HIDE_FULLSCREEN: AtomicBool = AtomicBool::new(true);
/// 信息条是否启用（看门狗只接管启用状态下的显示/隐藏）
static ENABLED: AtomicBool = AtomicBool::new(false);
/// 看门狗是否已启动（幂等）
static WATCHDOG_STARTED: AtomicBool = AtomicBool::new(false);

/// 目标显示器：`primary`/空 → 主屏；未知 id → 主屏；注册表为空时回退首项。
pub(crate) fn target_display(settings: &TopBarSettings) -> Option<DisplayInfo> {
    let displays = crate::display::cached();
    if displays.is_empty() {
        return crate::display::primary_display();
    }
    let want = settings.display_id.trim();
    if !want.is_empty() && want != "primary" {
        if let Some(d) = displays.iter().find(|d| d.id == want) {
            return Some(d.clone());
        }
    }
    displays
        .iter()
        .find(|d| d.primary)
        .cloned()
        .or_else(|| displays.first().cloned())
}

/// 工作区物理矩形；工作区非法时回退整屏。
fn work_area_physical(d: &DisplayInfo) -> (i32, i32, i32, i32) {
    let r = if d.work_area.is_valid() {
        d.work_area
    } else {
        d.bounds
    };
    (r.x, r.y, r.width, r.height)
}

/// 信息条初始命中区（物理像素、客户区坐标）：全宽 × 高度，贴工作区顶/底。
///
/// 窗口区域同时决定 chrome-0 的可见范围：建窗时若只置空区域，前端首帧上报
/// 之前信息条完全不可见（上报失败时永远不可见）。先用配置矩形占位，
/// 前端上报后会被实测矩形覆盖。
pub(crate) fn bar_region(display: &DisplayInfo, topbar: &TopBarSettings) -> hit_test::HitRegion {
    let (_, _, w, h) = work_area_physical(display);
    let bar_h = ((topbar.height as f64) * display.scale_factor).round() as i32;
    let bar_h = bar_h.clamp(1, h.max(1));
    let y = if topbar.position == "bottom" {
        (h - bar_h).max(0)
    } else {
        0
    };
    hit_test::HitRegion {
        x: 0,
        y,
        w: w.max(1),
        h: bar_h,
    }
}

/// 纯函数：判断前台窗口矩形是否完整覆盖显示器矩形（全屏判定）。
/// 仅比较几何：最大化的普通窗口只覆盖工作区（不含任务栏），不会命中。
pub(crate) fn covers_monitor(window: (i32, i32, i32, i32), monitor: (i32, i32, i32, i32)) -> bool {
    let (wx, wy, ww, wh) = window;
    let (mx, my, mw, mh) = monitor;
    ww > 0 && wh > 0 && wx <= mx && wy <= my && wx + ww >= mx + mw && wy + wh >= my + mh
}

fn class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 64];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    if n <= 0 {
        String::new()
    } else {
        String::from_utf16_lossy(&buf[..n as usize])
    }
}

/// 前台窗口是否处于全屏（桌面/任务栏/本进程窗口不算）。
fn foreground_is_fullscreen() -> bool {
    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() {
            return false;
        }
        // 本进程窗口（控制台/浮层）前台时信息条保持可见
        let mut pid = 0u32;
        GetWindowThreadProcessId(fg, Some(&mut pid));
        if pid == GetCurrentProcessId() {
            return false;
        }
        // 桌面（Win+D 会临时把 WorkerW/Progman 提到前台）与任务栏不算全屏
        if matches!(
            class_name(fg).as_str(),
            "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
        ) {
            return false;
        }
        if !IsWindowVisible(fg).as_bool() || IsIconic(fg).as_bool() {
            return false;
        }
        let mut wr = RECT::default();
        if GetWindowRect(fg, &mut wr).is_err() {
            return false;
        }
        let monitor = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(monitor, &mut mi).as_bool() {
            return false;
        }
        let m = mi.rcMonitor;
        covers_monitor(
            (wr.left, wr.top, wr.right - wr.left, wr.bottom - wr.top),
            (m.left, m.top, m.right - m.left, m.bottom - m.top),
        )
    }
}

/// 创建 chrome-0 窗口（已存在则直接复用）。
fn create(
    app: &AppHandle,
    display: &DisplayInfo,
    topbar: &TopBarSettings,
) -> Result<tauri::WebviewWindow, String> {
    let (lx, ly, lw, lh) = display.logical_work_area();

    let w = tauri::WebviewWindowBuilder::new(
        app,
        CHROME_LABEL,
        tauri::WebviewUrl::App("index.html?role=chrome".into()),
    )
    .title("LuminaDesk Chrome")
    .position(lx, ly)
    .inner_size(lw, lh)
    .transparent(true)
    .no_redirection_bitmap(true)
    .decorations(false)
    .skip_taskbar(true)
    .resizable(false)
    .visible(false)
    .additional_browser_args(&crate::desktop_layer::webview_args_for(app, "chrome"))
    .build()
    .map_err(|e| e.to_string())?;

    let hwnd = HWND(w.hwnd().map_err(|e| e.to_string())?.0);
    // 子类化必须先于几何 SetWindowPos：让首次重排的 WM_NCCALCSIZE 返回 0，
    // 否则 tao 的阴影内缩会把 webview 子窗缩小一圈（见 window_assembly 注释）
    install_subclass(hwnd, wnd_proc);
    remove_system_frame(hwnd);
    // 区域同时是可见范围：信息条开启时先用配置矩形占位（否则首帧上报前不可见，
    // 上报链路异常时永远不可见）；仅悬浮 Dock 时保持空区域，等 Dock 自己上报。
    if topbar.enabled {
        set_window_region(hwnd, &[bar_region(display, topbar)]);
    } else {
        set_window_region(hwnd, &[]);
    }

    unsafe {
        // 免激活（点击信息条不抢焦点）+ TOOLWINDOW（不进 alt-tab/任务栏）
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        SetWindowLongPtrW(
            hwnd,
            GWL_EXSTYLE,
            (ex | WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0) as isize,
        );
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
        SetWindowLongPtrW(hwnd, GWL_STYLE, borderless_style(style) as isize);
    }
    log::info!(
        "chrome window created: display={} work=({},{},{},{}) scale={}",
        display.id,
        lx,
        ly,
        lw,
        lh,
        display.scale_factor
    );
    Ok(w)
}

/// 用一份客户端物理像素矩形集合设置窗口区域（空集合 → 整窗不可命中）。
fn set_window_region(hwnd: HWND, regions: &[hit_test::HitRegion]) {
    unsafe {
        let total = CreateRectRgn(0, 0, 0, 0);
        if total.0.is_null() {
            return;
        }
        for r in regions {
            if r.w <= 0 || r.h <= 0 {
                continue;
            }
            let part = CreateRectRgnIndirect(&RECT {
                left: r.x,
                top: r.y,
                right: r.x + r.w,
                bottom: r.y + r.h,
            });
            if part.0.is_null() {
                continue;
            }
            let _ = CombineRgn(Some(total), Some(total), Some(part), RGN_OR);
            let _ = DeleteObject(HGDIOBJ(part.0));
        }
        // 成功时系统接管区域生命周期，不可再释放；失败才需要自己回收
        if SetWindowRgn(hwnd, Some(total), true) == 0 {
            let _ = DeleteObject(HGDIOBJ(total.0));
        }
    }
}

/// 命中区变更后按最新矩形裁剪 chrome-0。
///
/// 根因：chrome-0 是**全屏置顶**窗口，非信息条区靠 `WM_NCHITTEST` 返回
/// `HTTRANSPARENT` 透传；但该返回值只在**同一线程**的窗口间级联，无法把点击
/// 交给 Explorer / 其它进程的窗口，于是全屏 topmost 窗会吞掉整个系统的点击
/// （桌面图标、其它应用全部点不动）。改为裁剪窗口区域后，区域外的像素根本
/// 不属于本窗口，点击天然落到下方进程。
pub fn apply_click_region(app: &AppHandle, regions: &[hit_test::HitRegion]) {
    // 拖动/缩放期间保持整窗可点：此时上报的是中间态尺寸，裁剪会打断拖动；
    // 锁释放时按最新快照统一恢复（见 set_click_region_unrestricted）。
    if hit_test::hit_locked(CHROME_LABEL) {
        return;
    }
    let Some(w) = app.get_webview_window(CHROME_LABEL) else {
        return;
    };
    let Ok(h) = w.hwnd() else {
        return;
    };
    // 窗口区域既是命中区也是可见范围，留一条变更日志便于排查「信息条不显示」
    log::info!("chrome click region updated: {} rect(s)", regions.len());
    set_window_region(HWND(h.0), regions);
}

/// 恢复裁剪时使用的区域：前端已上报矩形 + 信息条兜底矩形（信息条开启时）。
/// 前端首帧上报缺失时，单用快照会把窗口裁成不可见。
fn current_regions(app: &AppHandle) -> Vec<hit_test::HitRegion> {
    let mut regions = hit_test::regions_snapshot(CHROME_LABEL);
    let topbar = crate::commands::topbar::load(app);
    if topbar.enabled {
        if let Some(display) = target_display(&topbar) {
            regions.push(bar_region(&display, &topbar));
        }
    }
    regions
}

/// 拖动/缩放命中锁期间取消区域裁剪（整窗可接收鼠标，指针可越出组件矩形）；
/// 释放后按 Rust 侧保存的最新命中区恢复。
pub fn set_click_region_unrestricted(app: &AppHandle, unrestricted: bool) {
    let Some(w) = app.get_webview_window(CHROME_LABEL) else {
        return;
    };
    let Ok(h) = w.hwnd() else {
        return;
    };
    let hwnd = HWND(h.0);
    if unrestricted {
        unsafe {
            let _ = SetWindowRgn(hwnd, None, true);
        }
    } else {
        set_window_region(hwnd, &current_regions(app));
    }
}

/// 按 `topbar.json` + `dock.json` 计算 chrome-0 的存续、几何与全屏避让。
///
/// - 顶部信息条开启或悬浮 Dock 开启时窗口存在，否则隐藏；
/// - 显示器优先取信息条选择，否则主屏（悬浮 Dock 跟随该屏幕）；
/// - 全屏避让：信息条开启时按用户配置，仅悬浮 Dock 时默认开启。
pub fn refresh(app: &AppHandle) -> Result<(), String> {
    let topbar = crate::commands::topbar::load(app);
    let dock = crate::commands::dock::load(app);
    let dock_floating = dock.enabled && dock.floating;
    let enabled = topbar.enabled || dock_floating;
    let auto_hide = if topbar.enabled {
        topbar.auto_hide_fullscreen
    } else {
        true
    };
    AUTO_HIDE_FULLSCREEN.store(auto_hide, Ordering::SeqCst);
    ENABLED.store(enabled, Ordering::SeqCst);

    if !enabled {
        if let Some(w) = app.get_webview_window(CHROME_LABEL) {
            if let Ok(h) = w.hwnd() {
                unsafe {
                    let _ = ShowWindow(HWND(h.0), SW_HIDE);
                }
            }
        }
        return Ok(());
    }

    let display = if topbar.enabled {
        target_display(&topbar)
    } else {
        crate::display::primary_display()
    }
    .ok_or("no display for chrome window")?;

    let window = match app.get_webview_window(CHROME_LABEL) {
        Some(w) => w,
        None => create(app, &display, &topbar)?,
    };
    let hwnd = HWND(window.hwnd().map_err(|e| e.to_string())?.0);
    let (x, y, w, h) = work_area_physical(&display);
    // 全屏应用前台时不抢显示（避免切换配置时信息条/Dock 闪一下），由看门狗随后恢复
    let fullscreen = auto_hide && foreground_is_fullscreen();
    let show = if fullscreen {
        SWP_NOACTIVATE | SWP_FRAMECHANGED
    } else {
        SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED
    };
    unsafe {
        // 置顶 + 免激活显示；几何随显示器/分辨率变化重新校准
        let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), x, y, w, h, show);
    }
    // 信息条开启时，窗口区域至少覆盖信息条矩形：配置变更（启用/改位置/改高度）后
    // 即使前端上报尚未到达，也不会因为区域为空或只含 Dock 矩形而让信息条不可见。
    // 前端随后上报的实测矩形会整体替换这里的兜底区域。
    if topbar.enabled {
        let mut regions = hit_test::regions_snapshot(CHROME_LABEL);
        regions.push(bar_region(&display, &topbar));
        set_window_region(hwnd, &regions);
    }
    Ok(())
}

/// 启动全屏避让看门狗（幂等；进程内常驻，配置关闭时仅空转）。
pub fn start_watchdog(app: AppHandle) {
    if WATCHDOG_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("chrome-watchdog".into())
        .spawn(move || {
            let mut hidden = false;
            loop {
                std::thread::sleep(Duration::from_millis(700));
                if !ENABLED.load(Ordering::SeqCst) {
                    hidden = false;
                    continue;
                }
                let Some(w) = app.get_webview_window(CHROME_LABEL) else {
                    hidden = false;
                    continue;
                };
                let Ok(h) = w.hwnd() else { continue };
                let hwnd = HWND(h.0);
                let fullscreen =
                    AUTO_HIDE_FULLSCREEN.load(Ordering::SeqCst) && foreground_is_fullscreen();
                unsafe {
                    if fullscreen && !hidden {
                        let _ = ShowWindow(hwnd, SW_HIDE);
                        hidden = true;
                    } else if !fullscreen && hidden {
                        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                        hidden = false;
                    }
                }
            }
        });
    if let Err(e) = spawned {
        WATCHDOG_STARTED.store(false, Ordering::SeqCst);
        log::warn!("chrome watchdog spawn failed: {e}");
    }
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_NCCALCSIZE {
        // 整窗即客户区（同 widgets-0：绕开 tao 的阴影内缩）
        return LRESULT(0);
    } else if msg == WM_NCHITTEST {
        // 命中区/锁按 chrome-0 独立查询：与桌面浮层互不影响
        if !hit_test::hit_locked(CHROME_LABEL) {
            let (sx, sy) = hit_test::unpack_lparam(lparam.0);
            let mut pt = POINT { x: sx, y: sy };
            if unsafe { ScreenToClient(hwnd, &mut pt) }.as_bool() {
                let regions = hit_test::regions_snapshot(CHROME_LABEL);
                if !hit_test::hit_at(&regions, pt.x, pt.y) {
                    return LRESULT(HTTRANSPARENT as isize);
                }
            }
        }
    } else if msg == WM_STYLECHANGING && wparam.0 != 0 {
        // tao 在 show/重排时会加回框架位，写入前剥掉（免系统圆角/边框）
        let ss = lparam.0 as *mut STYLESTRUCT;
        if !ss.is_null() {
            (*ss).styleNew = borderless_style((*ss).styleNew);
        }
    } else if msg == WM_STYLECHANGED {
        remove_system_frame(hwnd);
    }
    call_original(hwnd, msg, wparam, lparam)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn covers_monitor_exact_and_overflow() {
        let m = (0, 0, 1920, 1080);
        assert!(covers_monitor((0, 0, 1920, 1080), m));
        // 全屏窗口常超出显示器边界（无边框游戏/负坐标副屏）
        assert!(covers_monitor((-10, -10, 1940, 1100), m));
        assert!(covers_monitor(
            (-1920, 0, 1920, 1080),
            (-1920, 0, 1920, 1080)
        ));
    }

    #[test]
    fn covers_monitor_rejects_partial_and_maximized_work_area() {
        let m = (0, 0, 1920, 1080);
        // 最大化普通窗口只覆盖工作区（任务栏 40px）
        assert!(!covers_monitor((0, 0, 1920, 1040), m));
        assert!(!covers_monitor((100, 100, 1000, 800), m));
        // 非法尺寸
        assert!(!covers_monitor((0, 0, 0, 0), m));
    }

    fn test_display(scale_factor: f64) -> DisplayInfo {
        use crate::display::RectPx;
        DisplayInfo {
            id: "disp-test".into(),
            device_name: "\\\\.\\DISPLAY1".into(),
            name: "DISPLAY1".into(),
            primary: true,
            bounds: RectPx {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
            work_area: RectPx {
                x: 0,
                y: 0,
                width: 1920,
                height: 1040,
            },
            dpi: (96.0 * scale_factor).round() as u32,
            scale_factor,
            last_seen: 0,
        }
    }

    #[test]
    fn bar_region_top_and_bottom_with_scale() {
        let display = test_display(1.0);
        let top = bar_region(
            &display,
            &TopBarSettings {
                enabled: true,
                height: 38,
                ..TopBarSettings::default()
            },
        );
        assert_eq!((top.x, top.y, top.w, top.h), (0, 0, 1920, 38));

        let bottom = bar_region(
            &display,
            &TopBarSettings {
                enabled: true,
                position: "bottom".into(),
                height: 38,
                ..TopBarSettings::default()
            },
        );
        assert_eq!(
            (bottom.x, bottom.y, bottom.w, bottom.h),
            (0, 1002, 1920, 38)
        );

        // 125% 缩放：逻辑高度 38 → 物理 48
        let scaled = bar_region(
            &test_display(1.25),
            &TopBarSettings {
                enabled: true,
                height: 38,
                ..TopBarSettings::default()
            },
        );
        assert_eq!(scaled.h, 48);
    }

    #[test]
    fn bar_region_clamps_overflow() {
        let display = test_display(1.0);
        let region = bar_region(
            &display,
            &TopBarSettings {
                enabled: true,
                position: "bottom".into(),
                height: 72,
                ..TopBarSettings::default()
            },
        );
        // 高度超出工作区时整体贴满，不出现负 y
        let tiny = DisplayInfo {
            work_area: crate::display::RectPx {
                x: 0,
                y: 0,
                width: 1920,
                height: 20,
            },
            ..display
        };
        let clamped = bar_region(
            &tiny,
            &TopBarSettings {
                enabled: true,
                position: "bottom".into(),
                height: 72,
                ..TopBarSettings::default()
            },
        );
        assert_eq!(clamped.y, 0);
        assert_eq!(clamped.h, 20);
        assert_eq!(region.h, 72);
    }
}
