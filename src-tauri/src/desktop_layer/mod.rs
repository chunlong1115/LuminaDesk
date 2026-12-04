//! 桌面层服务入口：状态、窗口创建/重建、挂载/卸载、状态查询。
//!
//! spike 已验证的四大关键实现（<spike-dir> 实测，本模块为产品化移植）：
//! 1. 启动顺序：先 show → 等 1.5s tao 样式落定 → 再 attach（否则 GWL_STYLE 重应用断父链）
//! 2. 透明：attach 时加 WS_EX_NOREDIRECTIONBITMAP（tao blur-behind 对子窗口失效，黑块根因）
//! 3. find_wallpaper_workerw 枚举优先（父==Progman 且无 SHELLDLL_DefView），找不到才发 0x052C
//! 4. 重建唯一 label：explorer 死后 Tauri label 永久泄漏，重建用 container-{monitor}-g{n}

pub mod attach;
pub mod host;
pub mod watchdog;

use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};
use windows::core::w;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, RegisterClassW, SetWindowPos, ShowWindow, CS_HREDRAW,
    CS_VREDRAW, HTTRANSPARENT, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SW_HIDE, SW_SHOW,
    WM_DESTROY, WM_NCCALCSIZE, WM_NCHITTEST, WNDCLASSW, WS_EX_NOACTIVATE,
    WS_EX_NOREDIRECTIONBITMAP, WS_EX_TOOLWINDOW, WS_POPUP,
};

use crate::events::LAYER_CHANGED;
use crate::window_assembly::{remove_system_frame, sanitize_frame};

pub use attach::{from_isize, to_isize};

/// 运行时桌面拓扑
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Topology {
    /// Win10 ~ Win11 23H2：壁纸层是顶层 WorkerW，GetParent() == Progman
    Classic,
    /// Win11 24H2+：WorkerW 是 Progman 的直接子窗口（本机不可实测，阶段 2 VM 验证）
    Raised24H2,
    /// 无 Progman（RDP 等会话）
    None,
}

/// 当前挂载宿主（WorkerW/Progman）句柄；0 = 未挂载
pub static HOST_HWND: AtomicIsize = AtomicIsize::new(0);
pub static ATTACHED: AtomicBool = AtomicBool::new(false);
/// 桌面层启用开关：用户关闭后，看门狗不再自动重挂（直到手动挂载）。
/// 启动时由 settings.desktop_layer_enabled 初始化，手动挂载/卸载时更新。
pub static ENABLED: AtomicBool = AtomicBool::new(true);

pub fn set_enabled(on: bool) {
    ENABLED.store(on, Ordering::SeqCst);
}

pub fn is_enabled() -> bool {
    ENABLED.load(Ordering::SeqCst)
}
/// P0 优化：容器窗口改用纯 Win32 原生窗口（无 WebView2），HWND 直接存静态。
/// 原 container WebView2 渲染空页面（前端 ContainerPage 非 overlay 时 return null），
/// 完全是浪费——砍掉省一个 ~30-50MB 的 WebView2 进程，还消除 0x800700AA 并发初始化源。
pub static CONTAINER_HWND: AtomicIsize = AtomicIsize::new(0);

/// 兼容旧调用：容器 label（原生窗口不再用 Tauri label，保留仅防外部引用编译报错）
#[allow(dead_code)]
pub fn container_label() -> String {
    "container-0".into()
}

pub fn container_hwnd(_app: &AppHandle) -> Option<HWND> {
    let h = CONTAINER_HWND.load(Ordering::SeqCst);
    if h == 0 {
        None
    } else {
        Some(from_isize(h))
    }
}

/// 桌面层窗口防节流 flags 四件套（S4 实测：被遮挡 60s 滴答不间断）。
/// 注意：同一应用内所有窗口的 additionalBrowserArgs 必须完全一致
///（Tauri 2 单一共享 WebView2 环境按首个窗口参数初始化——spike 0x8007139F 根因）。
pub const DESKTOP_LAYER_ARGS: &str = "--disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-features=CalculateNativeWinOcclusion";

/// 为非首个 WebView2 窗口（container/widgets）生成独立 userDataDir 参数。
/// 根因：WebView2 同一 userDataDir 不支持并发初始化——control window 先建，
/// 但异步初始化尚未完成时 container 抢同一路径 → 0x800700AA 资源占用。
/// 解：每个窗口独立 userDataDir，彻底绕过初始化竞态。
pub fn webview_args_for(app: &tauri::AppHandle, suffix: &str) -> String {
    let mut base = DESKTOP_LAYER_ARGS.to_string();
    if let Ok(dir) = app.path().app_local_data_dir() {
        let sub = dir.join(format!("EBWebView_{suffix}"));
        // 确保目录存在
        let _ = std::fs::create_dir_all(&sub);
        base.push_str(&format!(" --user-data-dir=\"{}\"", sub.display()));
    }
    base
}

/// 容器物理几何：覆盖主显示器（全屏桌面层）。
/// 阶段 3 合并模式直接渲染 WidgetsLayer，组件坐标是桌面全局逻辑像素
/// （默认 x≈1200），容器若仍是 560×460 面板则组件全部落在视口外。
/// 显示器几何统一取 `display` 注册表（M1-08a）；注册表尚未就绪时才回退 tauri 主屏查询。
fn primary_monitor_rect(app: &AppHandle) -> Option<((i32, i32), (i32, i32))> {
    if let Some(r) = crate::display::primary_bounds_physical() {
        return Some(((r.x, r.y), (r.width, r.height)));
    }
    let m = app.monitor_from_point(0.0, 0.0).ok().flatten()?;
    Some((
        (m.position().x, m.position().y),
        (m.size().width as i32, m.size().height as i32),
    ))
}

/// P0 优化：创建纯 Win32 原生容器窗口（无 WebView2）。
/// 原 WebviewWindow 渲染空页面（前端 ContainerPage 非 overlay 时 return null），
/// 仅为占位挂到 WorkerW 下供 attach/壁纸自愈使用 → 砍掉省一个 WebView2 进程。
/// 窗口完全透明（WS_EX_NOREDIRECTIONBITMAP 去掉 GDI 后台缓冲，不画像素则透出壁纸）。
pub fn create_container_native(app: &AppHandle) -> Option<HWND> {
    use std::sync::Once;
    static REGISTER: Once = Once::new();
    REGISTER.call_once(|| {
        unsafe {
            let hinstance = GetModuleHandleW(None).unwrap_or_default();
            let wc = WNDCLASSW {
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(native_container_proc),
                hInstance: hinstance.into(),
                lpszClassName: w!("LuminaDeskContainer"),
                hCursor: Default::default(),
                hbrBackground: Default::default(), // 不画背景
                ..Default::default()
            };
            let _ = RegisterClassW(&wc);
        }
    });

    let ((mx, my), (mw, mh)) = primary_monitor_rect(app).unwrap_or(((0, 0), (1920, 1080)));
    log::info!("native container geometry: physical=({mx},{my}) size=({mw},{mh})");

    let hwnd = unsafe {
        CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_NOREDIRECTIONBITMAP,
            w!("LuminaDeskContainer"),
            w!("LuminaDesk Container"),
            WS_POPUP,
            mx,
            my,
            mw,
            mh,
            None,
            None,
            None,
            None,
        )
    }
    .map_err(|e| log::error!("native container CreateWindowExW failed: {e}"))
    .ok()?;

    unsafe {
        // 先隐藏，attach 后再 show（避免闪烁）
        let _ = ShowWindow(hwnd, SW_HIDE);
        remove_system_frame(hwnd);
        CONTAINER_HWND.store(to_isize(hwnd), Ordering::SeqCst);
        log::info!("native container created: 0x{:X}", to_isize(hwnd));
    }
    Some(hwnd)
}

/// 原生容器窗口过程：不画内容、不接收鼠标（完全穿透到下层桌面窗口）。
unsafe extern "system" fn native_container_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_NCCALCSIZE {
        return LRESULT(0); // client=outer，无边框
    }
    if msg == WM_NCHITTEST {
        // 关键：container 是空占位窗口，必须返回 HTTRANSPARENT 让 WindowFromPoint 跳过它，
        // 否则双击桌面空白时会先命中 container（覆盖全屏）→ resolve_real_target 跳到
        // SHELLDLL_DefView → is_desktop_blank 判 false → 双击隐藏失效。
        return LRESULT(HTTRANSPARENT as isize);
    }
    if msg == WM_DESTROY {
        // 窗口被外部销毁（explorer 重启等）：清零静态，让 watchdog 重建
        CONTAINER_HWND.store(0, Ordering::SeqCst);
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

/// 预挂载：show 一下让 DWM 认识窗口，清一次框架样式，再停到屏外避免可见。
/// 原生窗口无 tao 样式重算问题，逻辑比 WebviewWindow 版简单很多。
pub fn prepare_pre_attach(hwnd: HWND) {
    unsafe {
        let _ = ShowWindow(hwnd, SW_SHOW);
        sanitize_frame(hwnd);
        let _ = SetWindowPos(
            hwnd,
            None,
            -32000,
            -32000,
            0,
            0,
            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
    }
}

/// 重建原生容器窗口（explorer 重启销毁子窗口后重建）。
pub fn recreate_container(app: &AppHandle) -> Option<HWND> {
    for attempt in 0..3 {
        if let Some(h) = create_container_native(app) {
            return Some(h);
        }
        log::warn!("recreate attempt {attempt} failed, retrying in 1s");
        std::thread::sleep(Duration::from_millis(1000));
    }
    log::error!("recreate: all attempts failed");
    None
}

/// 完整挂载流程：拓扑探测 → 宿主定位 → SetParent → 状态更新 + 事件广播
pub fn attach_container(app: &AppHandle, why: &str) -> Result<String, String> {
    if host::is_rdp_session() {
        return Err("RDP session — desktop layer paused".into());
    }
    let topo = host::detect_topology();
    if topo == Topology::None {
        return Err("no Progman (RDP or shell not ready)".into());
    }
    let host = match topo {
        Topology::Classic => host::find_wallpaper_workerw(),
        Topology::Raised24H2 => host::find_raised_workerw(),
        Topology::None => unreachable!(),
    }
    .ok_or("host window not found")?;
    let container = container_hwnd(app).ok_or("container window not found")?;
    // 与建窗共用主显示器物理矩形；attach 内部以 rcMonitor − 宿主矩形换算子窗坐标，
    // 故偏移传 (0,0) 即让容器覆盖整个显示器
    let (_, (mw, mh)) = primary_monitor_rect(app).ok_or("primary monitor not found")?;
    attach::attach(container, host, topo, 0, 0, mw, mh)?;
    HOST_HWND.store(to_isize(host), Ordering::SeqCst);
    ATTACHED.store(true, Ordering::SeqCst);
    log::info!(
        "attach ok ({why}) topo={topo:?} host=0x{:X}",
        to_isize(host)
    );
    let _ = app.emit(
        LAYER_CHANGED,
        serde_json::json!({ "attached": true, "topology": format!("{topo:?}") }),
    );
    Ok("attached".into())
}

pub fn detach_container(app: &AppHandle) -> Result<String, String> {
    if let Some(c) = container_hwnd(app) {
        attach::detach(c);
    }
    ATTACHED.store(false, Ordering::SeqCst);
    HOST_HWND.store(0, Ordering::SeqCst);
    log::info!("detached");
    let _ = app.emit(LAYER_CHANGED, serde_json::json!({ "attached": false }));
    Ok("detached".into())
}

/// 状态查询（前端「刷新状态」与诊断用）
pub fn layer_status(app: &AppHandle) -> String {
    let topo = host::detect_topology();
    let host = HOST_HWND.load(Ordering::SeqCst);
    let container = container_hwnd(app);
    let attached_flag = ATTACHED.load(Ordering::SeqCst);
    let verified = match (container, host) {
        (Some(c), h) if h != 0 => attach::is_attached(c, from_isize(h)),
        _ => false,
    };
    format!(
        "topology: {topo:?}\nhost(WorkerW): 0x{host:X}\ncontainer: {}\nattached(flag): {attached_flag}\nverified: {verified}\nrdp_session: {}",
        container
            .map(|h| format!("0x{:X}", to_isize(h)))
            .unwrap_or_else(|| "not-found".into()),
        host::is_rdp_session(),
    )
}
