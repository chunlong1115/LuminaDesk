//! 桌面右键替换 + 双击空白快速隐藏（可选功能，共用同一 WH_MOUSE_LL 钩子）：
//! - 右键：拦截桌面区域（Progman/WorkerW/SHELLDLL_DefView），转发前端显示自定义菜单
//! - Shift + 右键：放行给系统，弹出 Windows 原生桌面菜单（自绘菜单的「更多选项」兜底）
//! - 左键双击：桌面空白处双击 → 发事件，前端隐藏/显示全部桌面内容（Fences Quick-hide）
//!
//! 设计约束：
//! - 钩子挂在专用线程（LL 钩子要求安装线程有消息泵），channel 控制安装/卸载
//! - 命中过滤与双击判定逻辑抽纯函数（可单测）
//! - 开关持久化到 settings.json（desktop_menu_enabled / quick_hide_enabled）
//! - 风险标注：全局钩子对安全软件可见；阶段 5 签名后复验

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender};
use std::time::Instant;

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetDoubleClickTime, GetKeyState, VK_SHIFT};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetAncestor, GetClassNameW, GetMessageW, GetParent, GetSystemMetrics,
    GetWindow, GetWindowRect, GetWindowThreadProcessId, SendMessageTimeoutW, SetWindowsHookExW,
    UnhookWindowsHookEx, WindowFromPoint, GA_ROOT, GW_HWNDNEXT, GW_HWNDPREV, HHOOK, HTTRANSPARENT,
    MSG, MSLLHOOKSTRUCT, SMTO_ABORTIFHUNG, SM_CXDOUBLECLK, SM_CYDOUBLECLK, WH_MOUSE_LL,
    WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_NCHITTEST, WM_RBUTTONDOWN,
};

use crate::events::{DESKTOP_MENU_CLICK, DESKTOP_QUICK_HIDE};

/// 钩子线程控制消息：一次性下发两个功能的开关，仅在其一开启时安装钩子
enum HookCmd {
    Set { menu: bool, quick_hide: bool },
}

/// 右键菜单 / 双击隐藏的当前开关（钩子回调线程读取）
static MENU_ENABLED: AtomicBool = AtomicBool::new(false);
static QUICK_HIDE_ENABLED: AtomicBool = AtomicBool::new(false);

/// 上一次桌面左键（用于自行判定双击：LL 钩子只会收到单次 DOWN 消息）
static LAST_CLICK: std::sync::Mutex<Option<(Instant, i32, i32)>> = std::sync::Mutex::new(None);

/// 命中过滤（纯逻辑，可单测）：桌面层窗口类
pub(crate) fn class_is_desktop(cls: &str) -> bool {
    matches!(cls, "Progman" | "WorkerW" | "SHELLDLL_DefView")
}

/// 沿父链向上查找（最多 4 层）判断窗口是否属于桌面层
pub(crate) fn is_desktop_click(hwnd: HWND) -> bool {
    let mut h = hwnd;
    for _ in 0..4 {
        unsafe {
            let mut buf = [0u16; 64];
            let len = GetClassNameW(h, &mut buf);
            let cls = String::from_utf16_lossy(&buf[..len as usize]);
            if class_is_desktop(&cls) {
                return true;
            }
            match GetParent(h) {
                Ok(p) if !p.0.is_null() => h = p,
                _ => break,
            }
        }
    }
    false
}

/// 读取窗口类名（最多 63 字符，空终止）
fn class_name(hwnd: HWND) -> String {
    unsafe {
        let mut buf = [0u16; 64];
        let len = GetClassNameW(hwnd, &mut buf);
        String::from_utf16_lossy(&buf[..len as usize])
    }
}

/// 判断窗口是否属于当前进程（用于过滤自身窗口）
unsafe fn is_self_window(hwnd: HWND) -> bool {
    let mut pid = 0u32;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    pid == GetCurrentProcessId()
}

/// 穿透自身窗口：WindowFromPoint 先命中我们的覆盖全屏的 widgets/container 窗口，
/// 需向下遍历 Z 序跳过所有本进程窗口，直到找到真正接收鼠标的目标窗口。
/// 返回空 HWND 表示没找到（理论上不会，桌面肯定有窗口）。
fn resolve_real_target(mut hwnd: HWND) -> HWND {
    unsafe {
        // 最多向下找 32 层——正常桌面层级 5~10 层足够
        for _ in 0..32 {
            if hwnd.0.is_null() {
                break;
            }
            if !is_self_window(hwnd) {
                return hwnd;
            }
            hwnd = GetWindow(hwnd, GW_HWNDPREV).unwrap_or_default();
        }
    }
    hwnd
}

/// 向指定窗口发送 WM_NCHITTEST 查询其在屏幕点 pt 的命中结果。
/// 返回 None 表示查询失败/超时；Some(HTTRANSPARENT) 表示该窗口在该点可穿透。
fn send_nchittest(h: HWND, pt: POINT) -> Option<isize> {
    // WM_NCHITTEST 的 lParam 是屏幕坐标（低 16 位 x，高 16 位 y）
    let packed = (((pt.y as u32) & 0xFFFF) << 16) | ((pt.x as u32) & 0xFFFF);
    let mut out: usize = 0;
    let r = unsafe {
        SendMessageTimeoutW(
            h,
            WM_NCHITTEST,
            WPARAM(0),
            LPARAM(packed as isize),
            SMTO_ABORTIFHUNG,
            20,
            Some(&mut out),
        )
    };
    if r.0 == 0 {
        None
    } else {
        Some(out as isize)
    }
}

/// 查询 widgets-0 在该屏幕点的命中结果（复用窗口自身的命中区逻辑）。
/// 返回 None 表示查询失败；Some(HTTRANSPARENT) 表示非组件/图标区（空白）。
fn nchittest_widgets(app: &tauri::AppHandle, pt: POINT) -> Option<isize> {
    use tauri::Manager;
    let w = app.get_webview_window(crate::widgets_layer::WIDGETS_LABEL)?;
    let h = HWND(w.hwnd().ok()?.0);
    send_nchittest(h, pt)
}

/// 判断屏幕点 pt 是否落在「桌面空白」上。
///
/// 系统桌面之上常驻 `TextInputHost` 的全屏 `Windows.UI.Core.CoreWindow`（输入法宿主），
/// 以及我们自己的 widgets-0 浮层。`WindowFromPoint` 会先命中它们，需要逐层剥掉。
///
/// 做法：`WindowFromPoint` 取叶子窗口 → `GetAncestor(GA_ROOT)` 取顶层根 →
/// 若根是自身进程窗口或系统 CoreWindow 叠层，则用 `GetWindow(GW_HWNDNEXT)` 向下继续，
/// 直到找到第一个「真实」窗口；该窗口是桌面根窗口才算桌面空白。
fn desktop_blank_at(app: &tauri::AppHandle, pt: POINT) -> bool {
    // 1) 必须不在 widgets-0 的组件/图标区（HTTRANSPARENT 才是空白）
    match nchittest_widgets(app, pt) {
        Some(hit) if hit == HTTRANSPARENT as isize => {}
        _ => return false,
    }
    // 2) 剥掉自身窗口与系统叠层，找到该点第一个真实窗口
    let mut h = unsafe { WindowFromPoint(pt) };
    log::debug!("[quick-hide] WFP leaf={:?}", class_name(h));
    for i in 0..16 {
        if h.0.is_null() {
            log::debug!("[quick-hide] iter{i} -> null");
            return false;
        }
        let root = unsafe { GetAncestor(h, GA_ROOT) };
        if root.0.is_null() {
            log::debug!("[quick-hide] iter{i} -> root null");
            return false;
        }
        let cls = class_name(root);
        let selfw = unsafe { is_self_window(root) };
        log::debug!("[quick-hide] iter{i} root={cls:?} self={selfw}");
        // 自身进程窗口（widgets-0）与系统输入法叠层 → 继续向下
        if selfw || cls == "Windows.UI.Core.CoreWindow" {
            h = match unsafe { GetWindow(root, GW_HWNDNEXT) } {
                Ok(n) => n,
                Err(_) => return false,
            };
            continue;
        }
        let ok = matches!(
            cls.as_str(),
            "WorkerW" | "Progman" | "SHELLDLL_DefView" | "SysListView32"
        );
        log::debug!("[quick-hide] decided {cls:?} -> {ok}");
        return ok;
    }
    false
}

/// 双击判定（纯逻辑，可单测）：两次左键的时间差 ≤ 系统双击间隔，
/// 且落点均在系统双击矩形的半宽/半高内。
/// `cx`/`cy` 传 SM_CXDOUBLECLK/SM_CYDOUBLECLK 的完整尺寸。
pub(crate) fn is_double_click(
    prev: Option<(Instant, i32, i32)>,
    now: Instant,
    x: i32,
    y: i32,
    double_ms: u32,
    cx: i32,
    cy: i32,
) -> bool {
    let Some((t, px, py)) = prev else {
        return false;
    };
    let within_time = now.duration_since(t).as_millis() <= u128::from(double_ms);
    // 系统双击矩形以第一次点击为中心，半宽/半高为容差（至少 1px）
    let tol_x = (cx / 2).max(1);
    let tol_y = (cy / 2).max(1);
    within_time && (x - px).abs() <= tol_x && (y - py).abs() <= tol_y
}

/// 通知所有窗口：桌面空白处被双击（payload 标明来源，前端据此决定是否响应）
fn emit_quick_hide(on_desktop: bool) {
    log::info!("[quick-hide] toggle (on_desktop={on_desktop})");
    if let Ok(app) = HOOK_APP.try_lock() {
        if let Some(app) = app.as_ref() {
            use tauri::Emitter;
            let _ = app.emit(
                DESKTOP_QUICK_HIDE,
                serde_json::json!({ "onDesktop": on_desktop }),
            );
        }
    }
}

unsafe extern "system" fn mouse_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let msg = wparam.0 as u32;
        unsafe {
            if msg == WM_RBUTTONDOWN && MENU_ENABLED.load(Ordering::Relaxed) {
                let data = &*(lparam.0 as *const MSLLHOOKSTRUCT);
                let pt = POINT {
                    x: data.pt.x,
                    y: data.pt.y,
                };
                // Shift + 右键：不拦截，让 Windows 原生桌面菜单照常弹出，
                // 作为自绘菜单的「更多选项」兜底。
                let shift = GetKeyState(VK_SHIFT.0 as i32) < 0;
                if !shift {
                    // 先穿透自身全屏窗口，找到真正的目标窗口
                    let raw = WindowFromPoint(pt);
                    let target = resolve_real_target(raw);
                    if is_desktop_click(target) {
                        // 转成容器窗口局部坐标（事件只发坐标，前端自行画菜单）
                        if let Ok(app) = HOOK_APP.try_lock() {
                            if let Some(app) = app.as_ref() {
                                if let Some(hwnd) = super::desktop_layer::container_hwnd(app) {
                                    let mut wr = windows::Win32::Foundation::RECT::default();
                                    if GetWindowRect(hwnd, &mut wr).is_ok() {
                                        use tauri::Emitter;
                                        let _ = app.emit(
                                            DESKTOP_MENU_CLICK,
                                            serde_json::json!({
                                                "x": pt.x - wr.left,
                                                "y": pt.y - wr.top,
                                            }),
                                        );
                                    }
                                }
                            }
                        }
                        // 吞掉本次右键：系统默认桌面菜单不再弹出
                        return LRESULT(1);
                    }
                }
            }

            // LL 钩子一般以 WM_LBUTTONDOWN 上报按下；部分系统/驱动会在第二击上报
            // WM_LBUTTONDBLCLK，二者都视为「一次按下」，保证双击判定稳定
            if (msg == WM_LBUTTONDOWN || msg == WM_LBUTTONDBLCLK)
                && QUICK_HIDE_ENABLED.load(Ordering::Relaxed)
            {
                let data = &*(lparam.0 as *const MSLLHOOKSTRUCT);
                let pt = POINT {
                    x: data.pt.x,
                    y: data.pt.y,
                };
                // 判定「桌面空白」：
                // 1) widgets-0 的 WM_NCHITTEST 必须返回 HTTRANSPARENT（非图标/组件区）
                // 2) 该点下方最顶层的非自身窗口必须是桌面根窗口
                // 两者同时满足才触发隐藏——双击图标/组件或其他应用窗口都不会误触发。
                let app_opt = HOOK_APP.try_lock().ok().and_then(|g| g.as_ref().cloned());
                let (hit, blank) = match app_opt.as_ref() {
                    Some(app) => (nchittest_widgets(app, pt), desktop_blank_at(app, pt)),
                    None => (None, false),
                };
                log::debug!(
                    "[quick-hide] pt=({},{}) hit={:?} blank={}",
                    pt.x,
                    pt.y,
                    hit,
                    blank
                );
                if blank {
                    let now = Instant::now();
                    let double_ms = GetDoubleClickTime();
                    let cx = GetSystemMetrics(SM_CXDOUBLECLK);
                    let cy = GetSystemMetrics(SM_CYDOUBLECLK);
                    let mut last = LAST_CLICK.lock().unwrap_or_else(|e| e.into_inner());
                    let hit = is_double_click(*last, now, pt.x, pt.y, double_ms, cx, cy);
                    // 命中后清空，避免三连击被判定成两次双击
                    *last = if hit { None } else { Some((now, pt.x, pt.y)) };
                    drop(last);
                    if hit {
                        emit_quick_hide(true);
                    }
                } else {
                    // 点到图标/非桌面窗口：重置序列，避免「点图标 + 点空白」被误判为双击
                    *LAST_CLICK.lock().unwrap_or_else(|e| e.into_inner()) = None;
                }
                // 左键不吞：图标双击打开、框选等系统行为保持原样
            }
        }
    }
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

/// 事件发送所需 AppHandle（钩子线程通过 try_lock 读取；设置线程持锁时间极短）
static HOOK_APP: std::sync::Mutex<Option<tauri::AppHandle>> = std::sync::Mutex::new(None);

/// 启动钩子线程：安装 LL 钩子 + 消息泵（阻塞；放专用线程）
fn spawn(app: tauri::AppHandle, rx: Receiver<HookCmd>) {
    *HOOK_APP.lock().unwrap() = Some(app);
    std::thread::Builder::new()
        .name("lumina-mouse-hook".into())
        .spawn(move || hook_loop(rx))
        .expect("spawn mouse hook thread");
}

fn hook_loop(rx: Receiver<HookCmd>) {
    let mut hook: Option<HHOOK> = None;
    loop {
        // 无钩子时阻塞等命令；有钩子时以消息泵为主、命令为旁路
        let cmd = match hook {
            Some(_) => {
                // 泵一条消息（不阻塞太久），再查命令队列
                unsafe {
                    let mut msg = MSG::default();
                    if GetMessageW(&mut msg, None, 0, 0).as_bool() {
                        let _ = windows::Win32::UI::WindowsAndMessaging::TranslateMessage(&msg);
                        windows::Win32::UI::WindowsAndMessaging::DispatchMessageW(&msg);
                    }
                }
                rx.try_recv().ok()
            }
            None => rx.recv().ok(),
        };
        match cmd {
            // 两个功能共用一条钩子：任一开启即安装，全部关闭才卸载
            Some(HookCmd::Set { menu, quick_hide }) => {
                MENU_ENABLED.store(menu, Ordering::Relaxed);
                QUICK_HIDE_ENABLED.store(quick_hide, Ordering::Relaxed);
                let want = menu || quick_hide;
                if want && hook.is_none() {
                    unsafe {
                        use windows::Win32::Foundation::HINSTANCE;
                        let hmod = windows::Win32::System::LibraryLoader::GetModuleHandleW(None)
                            .unwrap_or_default();
                        let h = SetWindowsHookExW(
                            WH_MOUSE_LL,
                            Some(mouse_hook),
                            Some(HINSTANCE(hmod.0)),
                            0,
                        );
                        if h.is_err() {
                            log::error!("SetWindowsHookExW failed: {h:?}");
                            continue;
                        }
                        hook = Some(h.unwrap_or_default());
                        log::info!("desktop hook installed (menu={menu}, quick_hide={quick_hide})");
                    }
                } else if !want {
                    if let Some(h) = hook.take() {
                        unsafe {
                            let _ = UnhookWindowsHookEx(h);
                        }
                        // 关闭时清空双击序列，避免下次开启首个点击被误判
                        *LAST_CLICK.lock().unwrap_or_else(|e| e.into_inner()) = None;
                        log::info!("desktop hook uninstalled");
                    }
                }
            }
            None => {}
        }
    }
}

/// 全局命令通道（lib.rs 命令通过 send 控制钩子）
static HOOK_TX: std::sync::OnceLock<std::sync::Mutex<Sender<HookCmd>>> = std::sync::OnceLock::new();

/// 启动钩子线程（安装 LL 钩子 + 消息泵）
pub fn init(app: tauri::AppHandle) {
    let (tx, rx) = std::sync::mpsc::channel();
    if HOOK_TX.set(std::sync::Mutex::new(tx)).is_err() {
        log::warn!("hook channel already initialized");
        return;
    }
    spawn(app, rx);
}

fn send(cmd: HookCmd) {
    if let Some(tx) = HOOK_TX.get() {
        let _ = tx.lock().unwrap().send(cmd);
    }
}

/// 按当前设置同步钩子安装状态（任一功能开启即安装）
pub(crate) fn configure(menu: bool, quick_hide: bool) {
    send(HookCmd::Set { menu, quick_hide });
}

#[cfg(test)]
mod tests {
    use super::{class_is_desktop, is_double_click};
    use std::time::{Duration, Instant};

    #[test]
    fn desktop_classes_matched() {
        for c in ["Progman", "WorkerW", "SHELLDLL_DefView"] {
            assert!(class_is_desktop(c), "{c} 应命中桌面层");
        }
    }

    #[test]
    fn non_desktop_classes_rejected() {
        for c in [
            "Tauri Window",
            "Chrome_WidgetWin_1",
            "Shell_TrayWnd",
            "SysListView32",
            "",
        ] {
            assert!(!class_is_desktop(c), "{c} 不应命中桌面层");
        }
    }

    #[test]
    fn double_click_within_time_and_distance() {
        let t0 = Instant::now();
        assert!(is_double_click(
            Some((t0, 100, 200)),
            t0 + Duration::from_millis(120),
            104,
            198,
            500,
            8,
            8
        ));
    }

    #[test]
    fn slow_clicks_are_not_double_click() {
        let t0 = Instant::now();
        assert!(!is_double_click(
            Some((t0, 100, 200)),
            t0 + Duration::from_millis(900),
            100,
            200,
            500,
            8,
            8
        ));
    }

    #[test]
    fn distant_clicks_are_not_double_click() {
        let t0 = Instant::now();
        assert!(!is_double_click(
            Some((t0, 100, 200)),
            t0 + Duration::from_millis(100),
            140,
            200,
            500,
            8,
            8
        ));
    }

    #[test]
    fn first_click_is_never_double_click() {
        assert!(!is_double_click(None, Instant::now(), 10, 10, 500, 8, 8));
    }
}
