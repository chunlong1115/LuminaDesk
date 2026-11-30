//! 托盘菜单集成测试。
//!
//! 直接使用库公开的 `tray_menu` 模块，验证菜单 id → 动作的稳定映射、
//! 未知 id 的兜底行为，以及手动自愈的执行语义。
//! 不启动真实托盘/窗口，避免依赖桌面会话。

use std::cell::Cell;

use luminadesk_lib::tray_menu::{
    run_manual_heal, tray_action, TrayAction, MENU_HEAL_DESKTOP, MENU_LAYER_ATTACH,
    MENU_OPEN_CONTROL, MENU_OPEN_LOGS, MENU_QUIT,
};

#[test]
fn every_menu_item_maps_to_its_action() {
    let cases = [
        (MENU_OPEN_CONTROL, TrayAction::OpenControl),
        (MENU_LAYER_ATTACH, TrayAction::AttachLayer),
        (MENU_HEAL_DESKTOP, TrayAction::HealWallpaper),
        (MENU_OPEN_LOGS, TrayAction::OpenLogDir),
        (MENU_QUIT, TrayAction::Quit),
    ];
    for (id, expected) in cases {
        assert_eq!(tray_action(id), expected, "菜单 id「{id}」映射错误");
    }
}

#[test]
fn unknown_ids_are_ignored() {
    // 空串、拼写错误、大小写不一致、多余空格均不得误触发动作
    for id in [
        "",
        "heal-desktop-typo",
        "HEAL-DESKTOP",
        " heal-desktop",
        "heal-desktop ",
    ] {
        assert_eq!(tray_action(id), TrayAction::Ignore, "id「{id}」应被忽略");
    }
}

#[test]
fn menu_ids_are_unique() {
    let ids = [
        MENU_OPEN_CONTROL,
        MENU_LAYER_ATTACH,
        MENU_HEAL_DESKTOP,
        MENU_OPEN_LOGS,
        MENU_QUIT,
    ];
    let unique: std::collections::HashSet<&str> = ids.into_iter().collect();
    assert_eq!(unique.len(), ids.len(), "托盘菜单 id 存在重复");
}

#[test]
fn each_menu_item_has_distinct_action() {
    let ids = [
        MENU_OPEN_CONTROL,
        MENU_LAYER_ATTACH,
        MENU_HEAL_DESKTOP,
        MENU_OPEN_LOGS,
        MENU_QUIT,
    ];
    let actions: Vec<TrayAction> = ids.iter().map(|id| tray_action(id)).collect();
    for i in 0..actions.len() {
        for j in (i + 1)..actions.len() {
            assert_ne!(
                actions[i], actions[j],
                "菜单「{}」与「{}」映射到同一动作",
                ids[i], ids[j]
            );
        }
    }
}

#[test]
fn manual_heal_executes_once_and_reports_success() {
    let calls = Cell::new(0);
    let ok = run_manual_heal(|| {
        calls.set(calls.get() + 1);
        true
    });

    assert!(ok);
    assert_eq!(calls.get(), 1, "自愈应只执行一次");
}

#[test]
fn manual_heal_reports_failure_without_retry() {
    let calls = Cell::new(0);
    let ok = run_manual_heal(|| {
        calls.set(calls.get() + 1);
        false
    });

    assert!(!ok);
    // 失败不重试：重试策略交给调用方，函数本身只执行一次
    assert_eq!(calls.get(), 1);
}
