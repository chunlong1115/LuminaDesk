//! 托盘菜单定义：菜单项 id、id → 动作映射、手动自愈执行。
//!
//! 与 Tauri 托盘 API 解耦，便于单元测试与 `tests/` 下的集成测试复用。

/// 菜单项 id：构建与事件分发共用，避免字符串写错
pub const MENU_OPEN_CONTROL: &str = "open-control";
pub const MENU_LAYER_ATTACH: &str = "layer-attach";
pub const MENU_HEAL_DESKTOP: &str = "heal-desktop";
pub const MENU_TOGGLE_DESKTOP: &str = "toggle-desktop-content";
pub const MENU_OPEN_LOGS: &str = "open-logs";
pub const MENU_QUIT: &str = "quit";

/// 托盘菜单动作
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayAction {
    OpenControl,
    AttachLayer,
    HealWallpaper,
    /// 隐藏 / 显示全部桌面内容（与双击桌面空白处等价）
    ToggleDesktopContent,
    OpenLogDir,
    Quit,
    /// 未知 id（新增项或旧菜单残留）：忽略
    Ignore,
}

/// 菜单 id → 动作。纯函数，未知 id 一律忽略。
pub fn tray_action(id: &str) -> TrayAction {
    match id {
        MENU_OPEN_CONTROL => TrayAction::OpenControl,
        MENU_LAYER_ATTACH => TrayAction::AttachLayer,
        MENU_HEAL_DESKTOP => TrayAction::HealWallpaper,
        MENU_TOGGLE_DESKTOP => TrayAction::ToggleDesktopContent,
        MENU_OPEN_LOGS => TrayAction::OpenLogDir,
        MENU_QUIT => TrayAction::Quit,
        _ => TrayAction::Ignore,
    }
}

/// 手动自愈：执行壁纸重绘并记录结果。`redraw` 注入便于测试。
pub fn run_manual_heal(redraw: impl FnOnce() -> bool) -> bool {
    let ok = redraw();
    if ok {
        log::info!("manual wallpaper self-heal done");
    } else {
        log::warn!("manual wallpaper self-heal failed");
    }
    ok
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn tray_menu_ids_map_to_expected_actions() {
        assert_eq!(tray_action(MENU_OPEN_CONTROL), TrayAction::OpenControl);
        assert_eq!(tray_action(MENU_LAYER_ATTACH), TrayAction::AttachLayer);
        assert_eq!(tray_action(MENU_HEAL_DESKTOP), TrayAction::HealWallpaper);
        assert_eq!(
            tray_action(MENU_TOGGLE_DESKTOP),
            TrayAction::ToggleDesktopContent
        );
        assert_eq!(tray_action(MENU_OPEN_LOGS), TrayAction::OpenLogDir);
        assert_eq!(tray_action(MENU_QUIT), TrayAction::Quit);
    }

    #[test]
    fn unknown_menu_id_is_ignored() {
        assert_eq!(tray_action(""), TrayAction::Ignore);
        assert_eq!(tray_action("heal-desktop-typo"), TrayAction::Ignore);
    }

    #[test]
    fn menu_ids_are_unique() {
        let ids = [
            MENU_OPEN_CONTROL,
            MENU_LAYER_ATTACH,
            MENU_HEAL_DESKTOP,
            MENU_TOGGLE_DESKTOP,
            MENU_OPEN_LOGS,
            MENU_QUIT,
        ];
        let unique: std::collections::HashSet<&str> = ids.into_iter().collect();
        assert_eq!(unique.len(), ids.len());
    }

    #[test]
    fn manual_heal_runs_redraw_once_and_reports_success() {
        let calls = Cell::new(0);
        let ok = run_manual_heal(|| {
            calls.set(calls.get() + 1);
            true
        });
        assert!(ok);
        assert_eq!(calls.get(), 1);
    }

    #[test]
    fn manual_heal_reports_failure() {
        assert!(!run_manual_heal(|| false));
    }
}
