//! 顶层/桌面层窗口共用的原生装配：无边框样式换算与窗口过程子类化。
//!
//! 浮层（widgets-0）与容器（container-*）都经 tauri `decorations(false)` 建窗。
//! tao 对 undecorated 顶层窗口默认开启 decoration_shadow（PlatformSpecific 默认
//! true，tauri 未暴露关闭入口），其 WM_NCCALCSIZE 会按 calculate_insets_for_dpi
//! 把 client 内缩 (8,1,8,8)（96dpi 实测）——webview 偏移且右/下缘裁边。
//! 两窗口都必须让 WM_NCCALCSIZE 返回 0，故把「原过程登记表 + 转发出口」集中在此，
//! 各窗口只保留自己的附加消息分支（浮层：命中穿透/置底守卫；容器：无）。
//! Win32 交互路径不做单测（与 host/attach 同约定），纯函数有单测。

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::WindowsAndMessaging::{
    CallWindowProcW, DefWindowProcW, GetWindowLongPtrW, SetWindowLongPtrW, GWLP_WNDPROC, GWL_STYLE,
    WNDPROC, WS_CAPTION, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_SYSMENU, WS_THICKFRAME,
};

/// 主线程 id（setup 最早期记录）。
/// WebView2 窗口只能在主线程创建：同步命令本身跑在主线程，在事件循环回调里
/// 直接 build 会等自己 → 表现为只建出裸窗口（白屏/黑屏）且命令永不返回。
static MAIN_THREAD_ID: AtomicU32 = AtomicU32::new(0);

/// 记录主线程（须在 setup 最早期调用一次）。
pub fn init_main_thread() {
    unsafe { MAIN_THREAD_ID.store(GetCurrentThreadId(), Ordering::Relaxed) };
}

/// 当前是否在主线程；未记录时按主线程处理，避免初始化前误投递。
pub fn is_main_thread() -> bool {
    let id = MAIN_THREAD_ID.load(Ordering::Relaxed);
    id == 0 || unsafe { GetCurrentThreadId() == id }
}

/// 保证闭包在主线程执行（已在主线程则直接执行）。
pub fn on_main_thread(app: &tauri::AppHandle, f: impl FnOnce() + Send + 'static) {
    if is_main_thread() {
        f();
        return;
    }
    if let Err(e) = app.run_on_main_thread(f) {
        log::error!("run on main thread failed: {e}");
    }
}

/// 已子类化窗口的原窗口过程（key = hwnd）。
/// HashMap::new 非 const → OnceLock 惰性初始化
static ORIG_PROCS: OnceLock<Mutex<HashMap<isize, WNDPROC>>> = OnceLock::new();

fn procs() -> &'static Mutex<HashMap<isize, WNDPROC>> {
    ORIG_PROCS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 无边框样式换算：剥掉标题栏/调整边框类样式位（其余位如 WS_VISIBLE/CLIP* 保留）。
/// WM_NCCALCSIZE 返回 0 后这些位不参与布局，剥除是为了免 Snap Layouts 悬浮、
/// 系统菜单等系统行为。纯函数便于单测
pub(crate) fn borderless_style(style: u32) -> u32 {
    style & !(WS_CAPTION.0 | WS_THICKFRAME.0 | WS_SYSMENU.0 | WS_MINIMIZEBOX.0 | WS_MAXIMIZEBOX.0)
}

/// 去掉 Win11 的系统窗口装饰（圆角裁切 + 1px 边框线 + 活动窗口强调色描边）。
/// 桌面层窗口内容应直接落在壁纸上（参考 DeskBox / MyDockFinder 的格子观感），
/// 任何系统描边都会在边缘露出线与壁纸不协调的线；全屏浮层被激活时 Win11
/// 还会沿屏幕四边画一圈强调色边框（实测），故同时把可见边框厚度设为 0。
/// DWM 属性在 Win10/旧版本上不支持，失败忽略。
pub(crate) fn remove_system_frame(hwnd: HWND) {
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_VISIBLE_FRAME_BORDER_THICKNESS,
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
    };
    unsafe {
        let corner = DWMWCP_DONOTROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner as *const _ as *const core::ffi::c_void,
            std::mem::size_of_val(&corner) as u32,
        );
        // DWMWA_COLOR_NONE：不绘制系统边框
        let none: u32 = 0xFFFF_FFFE;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            &none as *const _ as *const core::ffi::c_void,
            std::mem::size_of_val(&none) as u32,
        );
        // Win11 22H2+：活动窗口强调色边框厚度归零（全屏浮层激活时沿屏幕四边
        // 出现一圈强调色描边，即用户反馈的「大边框」）
        let thickness: u32 = 0;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_VISIBLE_FRAME_BORDER_THICKNESS,
            &thickness as *const _ as *const core::ffi::c_void,
            std::mem::size_of_val(&thickness) as u32,
        );
    }
}

/// 重新剥离框架样式并清除 DWM 边框（幂等）。
/// tao 的样式模型对顶层窗口始终保留 WS_CAPTION：窗口 show / 重排时 tao 会按自身
/// 状态重算样式，把框架位加回来（实测挂载后容器样式回到 0x00CB0000 一类），
/// Win11 会据此沿全屏窗口绘制 1px 边框——即启动瞬间的「覆盖桌面的窗口边框」。
pub(crate) fn sanitize_frame(hwnd: HWND) {
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
        let stripped = borderless_style(style);
        if stripped != style {
            SetWindowLongPtrW(hwnd, GWL_STYLE, stripped as isize);
        }
    }
    remove_system_frame(hwnd);
}

/// 安装窗口过程子类化（幂等）：先记录原过程，再挂新过程。
/// 注意：必须在任何会触发 WM_NCCALCSIZE 的重排（SetWindowPos/SetParent/显示）
/// 之前调用，否则那次重排仍由 tao 以阴影内缩作答，wry 会按内缩后的 client
/// 摆放 webview 子窗
pub(crate) fn install_subclass(
    hwnd: HWND,
    proc: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT,
) {
    let key = hwnd.0 as isize;
    if procs().lock().unwrap().contains_key(&key) {
        return;
    }
    unsafe {
        let prev = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, proc as *const () as isize);
        let orig: WNDPROC = std::mem::transmute(prev);
        procs().lock().unwrap().insert(key, orig);
    }
}

/// 子类化过程统一出口：转发给原窗口过程（无登记时 DefWindowProc 兜底）
pub(crate) fn call_original(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let orig = procs()
        .lock()
        .unwrap()
        .get(&(hwnd.0 as isize))
        .copied()
        .flatten();
    match orig {
        // WNDPROC = Option<fn>（0.61 别名），Some(prev) 即 WNDPROC
        Some(prev) => unsafe { CallWindowProcW(Some(prev), hwnd, msg, wparam, lparam) },
        None => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::UI::WindowsAndMessaging::{
        WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_POPUP, WS_VISIBLE,
    };

    #[test]
    fn borderless_style_strips_frame_bits() {
        // 标题栏/调整边框/系统菜单/最小化/最大化位全部剥除
        let frame_bits =
            WS_CAPTION.0 | WS_THICKFRAME.0 | WS_SYSMENU.0 | WS_MINIMIZEBOX.0 | WS_MAXIMIZEBOX.0;
        assert_eq!(borderless_style(frame_bits), 0);
        // 其余位（VISIBLE/CLIPSIBLINGS/CLIPCHILDREN）原样保留
        let kept = WS_VISIBLE.0 | WS_CLIPSIBLINGS.0 | WS_CLIPCHILDREN.0;
        assert_eq!(borderless_style(frame_bits | kept), kept);
        // 空样式幂等
        assert_eq!(borderless_style(0), 0);
    }

    #[test]
    fn borderless_style_strips_observed_tao_restored_style() {
        // 实测回归：tao 在 show / 重排后把容器样式重算成 0x54CB0000
        // （CHILD|VISIBLE|CLIPSIBLINGS|CLIPCHILDREN + CAPTION/SYSMENU/MIN/MAX），
        // Win11 据此沿全屏窗口画一圈边框。剥离后必须只剩窗口行为位。
        let tao_restored = 0x54CB_0000u32;
        let stripped = borderless_style(tao_restored);
        assert_eq!(stripped, WS_CHILD.0 | WS_VISIBLE.0 | WS_CLIPSIBLINGS.0);
        // 再剥一次不应变化（WM_STYLECHANGING 拦截会被系统重复触发）
        assert_eq!(borderless_style(stripped), stripped);
    }

    #[test]
    fn borderless_style_keeps_popup_and_window_bits() {
        // 顶层/子窗口切换依赖 WS_POPUP/WS_CHILD，裁剪不得误伤；
        // 命中穿透相关位同样保留
        let style = WS_POPUP.0 | WS_CHILD.0 | WS_VISIBLE.0 | WS_CAPTION.0;
        let expected = WS_POPUP.0 | WS_CHILD.0 | WS_VISIBLE.0;
        assert_eq!(borderless_style(style), expected);
    }

    #[test]
    fn borderless_style_is_idempotent() {
        let frame_only = WS_CAPTION.0 | WS_THICKFRAME.0;
        assert_eq!(borderless_style(frame_only), 0);
        assert_eq!(borderless_style(borderless_style(frame_only)), 0);
    }
}
