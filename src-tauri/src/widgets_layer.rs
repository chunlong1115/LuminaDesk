//! 「浮于图标之上」小组件层窗口（widgets-0）：独立顶层透明窗口，位于桌面图标层之上、
//! 普通窗口之下（HWND_BOTTOM）；WM_NCHITTEST 非组件区返回 HTTRANSPARENT 点击穿透
//! （命中判定在 utils::hit_test，按窗口 label 隔离），组件区正常接收鼠标事件。
//! 便签/待办输入时 SetForegroundWindow 抢键盘焦点后立即置底收回桌面带：物理键盘只
//! 路由到前台线程的焦点窗口，必须激活；但 z 序与激活态正交——窗口保持前台/焦点继续
//! 收键，同时待在桌面带，透明区点击穿透到其上方的桌面窗口，输入期间桌面依然可点。
//! 旧实现抬顶后要等失焦才复位，其上方的全屏窗口会吞掉桌面点击且 blur 永不送达
//! （E2E「桌面不可操作」根因）；NOACTIVATE 全程保留（点击不激活不抬窗），
//! WM_KILLFOCUS 防御性置底兜底，WM_WINDOWPOSCHANGING 守卫拦截一切抬窗（双保险）。
//! 建窗即按主显示器逻辑几何落地（position+inner_size），避免 visible(false)+默认尺寸
//! 再原生 SetWindowPos 改几何导致 WebView2 dpr 冻结为 1.0（125% 缩放下实测）。
//! 建窗后再显式 SetWindowPos 到物理屏幕矩形（见 create 内注释）。
//! Win32 交互路径不做单测（与 host/attach 同约定），纯判定函数有单测，其余人工 E2E。

use std::sync::atomic::{AtomicIsize, Ordering};

use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::ScreenToClient;
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetShellWindow, GetSystemMetrics, GetTopWindow, GetWindow, GetWindowLongPtrW,
    GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow,
    SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_EXSTYLE, GWL_STYLE, GW_HWNDNEXT, GW_HWNDPREV,
    HTTRANSPARENT, HWND_BOTTOM, HWND_TOP, SC_MINIMIZE, SIZE_MINIMIZED, SM_CXSCREEN, SM_CYSCREEN,
    STYLESTRUCT, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    SWP_SHOWWINDOW, SW_SHOWNOACTIVATE, WINDOWPOS, WM_KILLFOCUS, WM_NCCALCSIZE, WM_NCHITTEST,
    WM_SIZE, WM_STYLECHANGED, WM_STYLECHANGING, WM_SYSCOMMAND, WM_WINDOWPOSCHANGING,
    WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};

use crate::utils::dpi::physical_to_logical;
use crate::utils::hit_test;
use crate::window_assembly::{
    borderless_style, call_original, install_subclass, remove_system_frame,
};

/// 浮层窗口 label（v1 主显示器；多显示器拓扑属后续任务）
pub const WIDGETS_LABEL: &str = "widgets-0";

/// 桌面带修复期间的 z 序放行开关：ensure_desktop_band 主动把浮层插到壁纸宿主
/// 正上方时必须让 WM_WINDOWPOSCHANGING 守卫放行，否则会被强制置底形成死循环
static BAND_RAISE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// WM_WINDOWPOSCHANGING 守卫判定：凡未声明 SWP_NOZORDER 且目标不是 HWND_BOTTOM 的
/// z 序调整一律强制置底——窗口必须永远留在桌面带（抬顶会把透明区点击透传引向其上方
/// 的全屏窗口被吞，E2E「桌面不可操作」根因；置底调用本身放行）
pub(crate) fn force_bottom_on_change(flags: u32, insert_after: isize) -> bool {
    flags & SWP_NOZORDER.0 == 0 && insert_after != HWND_BOTTOM.0 as isize
}

/// 创建浮层窗口：免激活 + TOOLWINDOW（不进 alt-tab）+ 覆盖主显示器工作区 + 置底。
/// 已存在则幂等返回。
/// 几何取**工作区**而非整屏：整屏浮层会盖住任务栏，任务栏点击被 WebView 子窗口吞掉
/// （表现为任务栏点不动）。工作区已扣除任务栏/停靠栏，Dock 也随之落在任务栏上方。
/// 几何在建窗参数按逻辑像素落地（而非建窗后原生 SetWindowPos 改尺寸）：
/// visible(false)+默认尺寸建窗会让 WebView2 缩放因子按初始上下文冻结，
/// 125% 缩放下实测 dpr 恒 1.0；建窗即给足目标几何则按其所在显示器 DPI 正确初始化。
/// 建窗后剥标题栏/调整边框类样式，并显式 SetWindowPos 到物理屏幕矩形。
/// client 偏移的根因不是样式而是 tao 的 WM_NCCALCSIZE 阴影内缩
/// （见 wnd_proc 的 WM_NCCALCSIZE 分支注释）。
pub fn create(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window(WIDGETS_LABEL).is_some() {
        return Ok(());
    }
    // 主显示器几何/缩放统一取 display 注册表（M1-08a）；
    // 注册表不可用时回退 tauri monitor 查询与全局工作区（仅最终兜底）
    let display = crate::display::primary_display();
    let monitor = app
        .monitor_from_point(0.0, 0.0)
        .map_err(|e| e.to_string())?
        .ok_or("primary monitor not found")?;
    let scale = display
        .as_ref()
        .map(|d| d.scale_factor)
        .unwrap_or_else(|| monitor.scale_factor());
    // 优先用逐屏工作区（扣除任务栏），取不到时回退整屏
    let (mx, my, mw, mh) = primary_work_area().unwrap_or((
        monitor.position().x,
        monitor.position().y,
        monitor.size().width as i32,
        monitor.size().height as i32,
    ));
    // 逻辑几何优先用注册表算好的「屏内逻辑工作区」（与 DPI 换算同一来源）；
    // 注册表缺失时按 tauri 的 scale_factor 现场折算
    let (lx, ly, lw, lh) = display
        .as_ref()
        .map(|d| d.logical_work_area())
        .unwrap_or_else(|| {
            let (lx, ly) = physical_to_logical((mx, my), scale);
            let (lw, lh) = physical_to_logical((mw, mh), scale);
            (lx, ly, lw, lh)
        });
    log::info!(
        "widgets layer geometry: monitor physical=({},{}) pos=({},{}) scale={} work=({},{},{},{}) -> logical=({},{}), size=({},{})",
        monitor.size().width,
        monitor.size().height,
        monitor.position().x,
        monitor.position().y,
        scale,
        mx,
        my,
        mw,
        mh,
        lx,
        ly,
        lw,
        lh
    );

    let w = tauri::WebviewWindowBuilder::new(
        app,
        WIDGETS_LABEL,
        tauri::WebviewUrl::App("index.html?role=widgets".into()),
    )
    .title("LuminaDesk Widgets")
    .position(lx, ly)
    .inner_size(lw, lh)
    .transparent(true)
    .no_redirection_bitmap(true)
    .decorations(false)
    .skip_taskbar(true)
    .resizable(false)
    .visible(false)
    .additional_browser_args(&crate::desktop_layer::webview_args_for(app, "widgets"))
    .build()
    .map_err(|e| e.to_string())?;
    let hwnd = HWND(w.hwnd().map_err(|e| e.to_string())?.0);

    // 子类化必须先于下方几何 SetWindowPos 挂上：否则那次重排的 WM_NCCALCSIZE 仍由
    // tao 以阴影内缩作答，WM_SIZE 时 wry 会按内缩后的 client 尺寸摆放 webview 子窗
    // （实测子窗 1904×1071 而非满屏）；先挂上则 NCCALCSIZE 返回 0、client=满屏，
    // 随后的 WM_SIZE 让 wry 把子窗排到整窗
    install_wnd_proc(hwnd);
    // 去掉 Win11 系统圆角/边框：纯桌面内容不应有窗口装饰（参考 DeskBox 格子观感）
    remove_system_frame(hwnd);

    unsafe {
        // 免激活（透明区穿透、组件区点击不抢焦点）+ TOOLWINDOW（不进 alt-tab/taskbar）
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        SetWindowLongPtrW(
            hwnd,
            GWL_EXSTYLE,
            (ex | WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0) as isize,
        );

        // 无边框：剥标题栏/调整边框类样式。tao 只对 CHILD 窗口剥 WS_CAPTION；
        // 顶层窗口保留的系统菜单/最大化按钮位会引出 Snap Layouts 悬浮、系统菜单
        // 等系统行为，对桌面层无意义。注意：client 偏移 (8,1) 的根因不是样式，
        // 而是 tao 的 WM_NCCALCSIZE 阴影内缩（见 wnd_proc 的 WM_NCCALCSIZE 分支）
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
        SetWindowLongPtrW(hwnd, GWL_STYLE, borderless_style(style) as isize);

        // 置底（桌面图标之上、普通窗口之下）+ 显式落地物理工作区矩形 + FRAMECHANGED
        // 重排 client + 首次显示。SetWindowPos 以物理像素计（进程 PMv2），直接取
        // 工作区物理值；WM_NCCALCSIZE 返回 0 后 outer=client=工作区矩形。
        // 若不显式带尺寸，创建期 outer（逻辑尺寸+阴影内缩，实测 1936×1089）会残留
        let _ = SetWindowPos(
            hwnd,
            Some(HWND_BOTTOM),
            mx,
            my,
            mw,
            mh,
            SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED,
        );
    }

    log::info!("widgets layer created: 0x{:X}", hwnd.0 as isize);
    Ok(())
}

/// 读取窗口类名（失败返回空串）
fn class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 64];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    if n <= 0 {
        String::new()
    } else {
        String::from_utf16_lossy(&buf[..n as usize])
    }
}

/// 桌面壁纸宿主：explorer 的 WorkerW / Progman。
/// 类名读不到时（受限令牌下 GetClassName 可能失败）回退为
/// 「与 Progman 同进程 + 覆盖整屏」判定。
fn is_desktop_host(hwnd: HWND) -> bool {
    if matches!(class_name(hwnd).as_str(), "WorkerW" | "Progman") {
        return true;
    }
    unsafe {
        let shell = GetShellWindow();
        if shell.0.is_null() || shell == hwnd {
            return false;
        }
        let mut a = 0u32;
        let mut b = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut a));
        GetWindowThreadProcessId(shell, Some(&mut b));
        if a == 0 || a != b {
            return false;
        }
        let mut r = RECT::default();
        if GetWindowRect(hwnd, &mut r).is_err() {
            return false;
        }
        let sw = GetSystemMetrics(SM_CXSCREEN);
        let sh = GetSystemMetrics(SM_CYSCREEN);
        (r.right - r.left) >= sw && (r.bottom - r.top) >= sh
    }
}

/// 自顶向下第一个可见的壁纸宿主（Win+D 时它会被提到普通窗口之上）
fn topmost_desktop_host() -> Option<HWND> {
    unsafe {
        let mut h = GetTopWindow(None).ok()?;
        loop {
            if IsWindowVisible(h).as_bool() && is_desktop_host(h) {
                return Some(h);
            }
            h = GetWindow(h, GW_HWNDNEXT).ok()?;
        }
    }
}

/// a 是否位于 b 之上（沿 b 的 z 序向上查找）
fn is_above(a: HWND, b: HWND) -> bool {
    unsafe {
        let mut h = GetWindow(b, GW_HWNDPREV).unwrap_or_default();
        while !h.0.is_null() {
            if h == a {
                return true;
            }
            h = GetWindow(h, GW_HWNDPREV).unwrap_or_default();
        }
    }
    false
}

/// 让浮层始终留在桌面带：可见 + 紧贴壁纸宿主之上。
/// Win+D（显示桌面）不是最小化窗口，而是把 explorer 的 WorkerW/Progman
/// 提到普通窗口之上——浮层仍留 z 序底部就会整层被壁纸盖住（实测）。
/// 故每次校验：壁纸宿主若高于浮层，就把浮层插到宿主正上方
/// （宿主 z 序前一个窗口之下），既不被壁纸遮住，也不盖住普通窗口；
/// 同时兜底恢复被隐藏/最小化的窗口。
pub fn ensure_desktop_band(app: &AppHandle) {
    let Some(w) = app.get_webview_window(WIDGETS_LABEL) else {
        return;
    };
    let Ok(h) = w.hwnd() else { return };
    let hwnd = HWND(h.0);
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
        let Some(host) = topmost_desktop_host() else {
            return;
        };
        // 宿主变化时记一次日志（500ms 轮询不能刷屏）
        static LAST_HOST: AtomicIsize = AtomicIsize::new(0);
        let hv = host.0 as isize;
        if LAST_HOST.swap(hv, Ordering::SeqCst) != hv {
            log::info!(
                "widgets band: desktop host=0x{hv:X} class='{}' above={}",
                class_name(host),
                is_above(host, hwnd)
            );
        }
        if !is_above(host, hwnd) {
            return;
        }
        // 宿主被提到浮层之上：插到宿主正上方（插在「宿主上面那个窗口」之下）；
        // 期间放行 WM_WINDOWPOSCHANGING 守卫，否则会被强制置底形成死循环
        let prev = GetWindow(host, GW_HWNDPREV).unwrap_or_default();
        let after = if prev.0.is_null() { HWND_TOP } else { prev };
        BAND_RAISE.store(true, Ordering::SeqCst);
        let r = SetWindowPos(
            hwnd,
            Some(after),
            0,
            0,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
        );
        BAND_RAISE.store(false, Ordering::SeqCst);
        log::info!(
            "widgets layer: raised above desktop host 0x{:X} ok={}",
            host.0 as isize,
            r.is_ok()
        );
    }
}

/// 显示器拓扑变化（分辨率/缩放/排列/热插拔）后，把浮层重新对齐到主屏工作区。
/// 几何仍以物理像素传入 SetWindowPos；WebView2 由 WM_DPICHANGED/WM_SIZE 自行适配。
pub fn realign(app: &AppHandle) {
    let Some(w) = app.get_webview_window(WIDGETS_LABEL) else {
        return;
    };
    let Ok(h) = w.hwnd() else { return };
    let Some((mx, my, mw, mh)) = primary_work_area() else {
        return;
    };
    unsafe {
        let r = SetWindowPos(
            HWND(h.0),
            Some(HWND_BOTTOM),
            mx,
            my,
            mw,
            mh,
            SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
        log::info!(
            "widgets layer realigned: work=({mx},{my},{mw},{mh}) ok={}",
            r.is_ok()
        );
    }
}

/// 主显示器工作区（物理像素，已扣除任务栏）。
/// 首选逐屏 `rcWork`（display 注册表）；仅当枚举失败时回退全局 `SPI_GETWORKAREA`。
fn primary_work_area() -> Option<(i32, i32, i32, i32)> {
    if let Some(r) = crate::display::primary_work_area_physical() {
        return Some((r.x, r.y, r.width, r.height));
    }
    spi_work_area()
}

/// 全局工作区兜底（仅主屏；多屏下不可作为唯一来源）
fn spi_work_area() -> Option<(i32, i32, i32, i32)> {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::UI::WindowsAndMessaging::{
        SystemParametersInfoW, SPI_GETWORKAREA, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    };
    let mut rect = RECT::default();
    unsafe {
        SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            Some(&mut rect as *mut RECT as *mut core::ffi::c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
        .ok()?;
    }
    let w = rect.right - rect.left;
    let h = rect.bottom - rect.top;
    if w <= 0 || h <= 0 {
        return None;
    }
    Some((rect.left, rect.top, w, h))
}

/// 窗口过程子类化（幂等，共享装配模块）：WM_NCCALCSIZE 归零 + WM_NCHITTEST 穿透
/// + WM_WINDOWPOSCHANGING 置底守卫 + WM_KILLFOCUS 恢复免激活
fn install_wnd_proc(hwnd: HWND) {
    install_subclass(hwnd, wnd_proc);
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_SYSCOMMAND && (wparam.0 as u32 & 0xFFF0) == SC_MINIMIZE {
        // 拒绝最小化：桌面浮层不属于「普通窗口」，Win+D / 最小化全部窗口的
        // 系统广播会把它压成最小化态，表现为整层桌面组件突然消失
        return LRESULT(0);
    } else if msg == WM_SIZE && wparam.0 as u32 == SIZE_MINIMIZED {
        // 兜底：部分路径直接 ShowWindow(SW_MINIMIZE) 不经过 WM_SYSCOMMAND。
        // 免激活还原（SW_SHOWNOACTIVATE 不抢焦点）并压回桌面带 z 序
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_BOTTOM),
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
            );
        }
        return LRESULT(0);
    } else if msg == WM_NCCALCSIZE {
        // 整窗即客户区（直接返回 0，不转发 tao）：tao 对 undecorated 顶层窗口
        // 默认开 decoration_shadow（PlatformSpecific 默认 true，tauri 未暴露关闭
        // 入口），其 WM_NCCALCSIZE 会把 client 按 calculate_insets_for_dpi 内缩
        // (8,1,8,8)（96dpi 实测）——webview 偏移 (8,1) 且右/下缘裁边，与
        // 「适应桌面大小」逐像素违背；本子类化先于 tao 执行，返回 0 使
        // client=outer=屏幕矩形。容器窗口复用同一归零策略（见 window_assembly）
        return LRESULT(0);
    } else if msg == WM_NCHITTEST {
        // 拖动/缩放期间整窗可点：否则指针越出组件矩形即透传，拖动中断。
        // 命中区/锁按窗口 label 隔离，chrome-0 的布局不会覆盖本窗口。
        if !hit_test::hit_locked(WIDGETS_LABEL) {
            // lparam = 屏幕坐标（有符号分量）→ 转客户区坐标 → 命中判定
            let (sx, sy) = hit_test::unpack_lparam(lparam.0);
            let mut pt = POINT { x: sx, y: sy };
            if unsafe { ScreenToClient(hwnd, &mut pt) }.as_bool() {
                let regions = hit_test::regions_snapshot(WIDGETS_LABEL);
                if !hit_test::hit_at(&regions, pt.x, pt.y) {
                    return LRESULT(HTTRANSPARENT as isize); // 非组件区 → 透传给下层
                }
            }
        }
    } else if msg == WM_WINDOWPOSCHANGING {
        // 守卫：拦截一切非置底的 z 序调整（防第三方/框架 SetWindowPos 抬窗）
        let wp = unsafe { &mut *(lparam.0 as *mut WINDOWPOS) };
        if force_bottom_on_change(wp.flags.0, wp.hwndInsertAfter.0 as isize)
            && !BAND_RAISE.load(Ordering::SeqCst)
        {
            wp.hwndInsertAfter = HWND_BOTTOM;
        }
    } else if msg == WM_STYLECHANGING && wparam.0 != 0 {
        // 与容器窗口同一防御：tao 在 show/重排时会把 WS_CAPTION 等框架位加回来，
        // Win11 据此沿全屏浮层画一圈边框；写入前先剥掉
        let ss = lparam.0 as *mut STYLESTRUCT;
        if !ss.is_null() {
            (*ss).styleNew = borderless_style((*ss).styleNew);
        }
    } else if msg == WM_STYLECHANGED {
        // 样式已变更：DWM 可能恢复默认边框装饰，立即再清一次
        remove_system_frame(hwnd);
    } else if msg == WM_KILLFOCUS {
        // 输入结束 → 恢复免激活 + 防御性置底（双保险）：set_active(true) 取焦后
        // 已立即置底，此处兜底防任何外因抬窗后霸顶——窗口霸顶时透明区点击
        // 透传会被其上方的全屏窗口吞掉，桌面不可操作；前端 blur 显式调
        // set_active(false) 同样幂等
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, (ex | WS_EX_NOACTIVATE.0) as isize);
            // 失焦后再压一次 DWM 装饰：激活期间可能被系统重绘出强调色边框
            remove_system_frame(hwnd);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_BOTTOM),
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
            );
        }
    }
    call_original(hwnd, msg, wparam, lparam)
}

/// 组件输入激活：SetForegroundWindow 抢键盘焦点后立即置底收回桌面带
/// （便签/待办输入）。物理键盘只路由到前台线程的焦点窗口，必须激活；
/// 置底（SWP_NOACTIVATE）不改变激活态——窗口保持前台/焦点继续收键，
/// 同时待在桌面带，其上方的桌面窗口照常接收透明区透传点击。
/// 点击触发本函数时 last-input 授权保证 SetForegroundWindow 成功；
/// 失焦由 WM_KILLFOCUS 兜底（恢复免激活 + 置底），前端 blur 显式调
/// false 幂等。
pub fn set_active(hwnd: HWND, active: bool) {
    install_wnd_proc(hwnd); // 确保 KILLFOCUS 兜底路径已挂
    unsafe {
        if active {
            // 激活 → 前台 + 焦点（WM_SETFOCUS → wry 子类化 MoveFocus →
            // WebView2 接管键盘）；同时抬顶，立即收回
            let _ = SetForegroundWindow(hwnd);
            // 激活后重刷 DWM 属性：Win11 会为前台窗口画强调色边框，全屏浮层
            // 激活时即表现为沿屏幕四边的一圈「大边框」，必须再次压掉
            remove_system_frame(hwnd);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_BOTTOM),
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
            );
        } else {
            // 输入结束防御性置底：把任何意外抬窗收回桌面带
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_BOTTOM),
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn force_bottom_decisions() {
        // 未声明 NOZORDER 且目标非置底 → 强制置底（无例外：窗口必须永远留在桌面带）
        assert!(force_bottom_on_change(0, 2));
        assert!(force_bottom_on_change(SWP_NOMOVE.0, 2));
        // 声明 NOZORDER 的调整放行（只改位置/尺寸不动 z 序）
        assert!(!force_bottom_on_change(SWP_NOZORDER.0, 2));
        // 目标是 HWND_BOTTOM 的调整放行
        assert!(!force_bottom_on_change(0, HWND_BOTTOM.0 as isize));
        assert!(!force_bottom_on_change(
            SWP_NOSIZE.0,
            HWND_BOTTOM.0 as isize
        ));
    }
}
