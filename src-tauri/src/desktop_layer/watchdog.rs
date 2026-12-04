//! 挂载看门狗（spike 实测移植）：
//! 5s 句柄校验 + 60s/5 次限流 + 2s 冷却 + 事件驱动重挂 + 死窗口重建（唯一 label）。
//!
//! 修复 4（S5 实测）：explorer 死后 Tauri 管理器对「外部销毁」的窗口无法释放 label，
//! close() 对已死窗口无效 → 每次重建用新 label（container-{monitor}-g{n}），
//! build 失败记录错误并带 1s 冷却重试 3 次。

use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};
use windows::Win32::UI::WindowsAndMessaging::{IsWindow, ShowWindow, SW_SHOW};

use crate::events::REATTACH_LIMIT;
use crate::shell_window::ShellEvent;

use super::{
    attach::{diagnose_attachment, from_isize, is_attached},
    attach_container, container_hwnd, is_enabled, recreate_container, CONTAINER_HWND, HOST_HWND,
};

/// 看门狗主循环（阻塞；放专用线程）
pub fn run(app: AppHandle, rx: Receiver<ShellEvent>) {
    let mut attempts: Vec<Instant> = Vec::new();
    let mut last_attach_check = Instant::now();
    loop {
        // 500ms 轮询：Win+D 不会发 shell 事件，且窗口也没被最小化
        // （explorer 把壁纸宿主提到顶层），只能靠周期校验修 z 序
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(ev) => {
                log::info!("shell event: {ev:?}");
                // 显示器拓扑变化（分辨率/缩放/排列/热插拔/任务栏位置）：
                // 刷新注册表并广播；仅在拓扑确有变化时重新对齐浮层、重挂容器，
                // 避免 WM_SETTINGCHANGE 高频触发无谓重排。
                if matches!(ev, ShellEvent::DisplayChange | ShellEvent::SettingChange) {
                    // 壁纸/显示器变化都可能影响玻璃纹理（事件内部 300ms 防抖）
                    crate::glass::notify_change();
                    if crate::display::refresh_if_changed(&app) {
                        crate::widgets_layer::realign(&app);
                    }
                }
                reattach(&app, &mut attempts);
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                // Win+D 等系统操作可能隐藏/最小化浮层或把壁纸宿主提到浮层之上
                crate::widgets_layer::ensure_desktop_band(&app);
                // 用户关闭桌面层后不再自动重挂（否则卸载会在 5s 内被看门狗撤销）
                if !is_enabled() {
                    continue;
                }
                // 挂载句柄校验每 5s 一次（微秒级开销，无需跟 500ms 同步）
                if last_attach_check.elapsed() < Duration::from_secs(5) {
                    continue;
                }
                last_attach_check = Instant::now();
                let host = HOST_HWND.load(std::sync::atomic::Ordering::SeqCst);
                if host == 0 {
                    // 从未成功挂载过：直接重试挂载（首挂失败也能自愈）
                    if let Err(e) = attach_container(&app, "watchdog-retry") {
                        log::warn!("watchdog attach retry failed: {e}");
                    } else {
                        let h = CONTAINER_HWND.load(std::sync::atomic::Ordering::SeqCst);
                        if h != 0 {
                            unsafe {
                                let _ = ShowWindow(from_isize(h), SW_SHOW);
                            }
                        }
                    }
                    continue;
                }
                let ok = container_hwnd(&app)
                    .map(|c| is_attached(c, from_isize(host)))
                    .unwrap_or(false);
                if !ok {
                    let diag = container_hwnd(&app)
                        .map(|c| diagnose_attachment(c, from_isize(host)))
                        .unwrap_or_else(|| "container not found".into());
                    log::warn!("watchdog: attachment broken ({diag}), re-attaching");
                    reattach(&app, &mut attempts);
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
}

/// 重挂（60s 内最多 5 次——25H2 反复重挂会永久失效，需限制频率）
pub fn reattach(app: &AppHandle, attempts: &mut Vec<Instant>) {
    if !is_enabled() {
        return;
    }
    let now = Instant::now();
    attempts.retain(|t| now.duration_since(*t) < Duration::from_secs(60));
    if attempts.len() >= 5 {
        log::warn!("reattach limit reached (5/min), giving up");
        let _ = app.emit(REATTACH_LIMIT, ());
        return;
    }
    attempts.push(now);

    // 宿主销毁会连带销毁子窗口：容器 HWND 可能已死，需重建窗口
    let dead = container_hwnd(app)
        .map(|h| !unsafe { IsWindow(Some(h)).as_bool() })
        .unwrap_or(true);
    if dead {
        log::info!("container HWND destroyed — recreating window");
        let _ = recreate_container(app);
    }

    std::thread::sleep(Duration::from_secs(2)); // 冷却，等 explorer 重建桌面
    match attach_container(app, "reattach") {
        Ok(s) => {
            log::info!("reattach: {s}");
            let h = CONTAINER_HWND.load(std::sync::atomic::Ordering::SeqCst);
            if h != 0 {
                unsafe {
                    let _ = ShowWindow(from_isize(h), SW_SHOW);
                }
            }
        }
        Err(e) => log::warn!("reattach failed: {e}"),
    }
}
