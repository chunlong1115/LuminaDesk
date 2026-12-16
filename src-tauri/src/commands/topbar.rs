//! 顶部信息条配置（topbar.json 为唯一数据源）。
//!
//! 与 `dock.json` 一致：Rust 单写者，前端各窗口通过 `lumina://topbar-changed`
//! 事件收敛。独立新增文件，不改动 settings.json 的 schema，也不升级全局版本号。
//! 默认关闭：首次启动不改变用户桌面。

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::persistence::{
    atomic_write, default_display_id, default_schema_version, load_with_fallback,
    with_config_write, CURRENT_SCHEMA_VERSION,
};

/// 顶部信息条配置变更广播（Rust → 所有窗口）
pub const TOPBAR_CHANGED: &str = "lumina://topbar-changed";

/// 高度范围（逻辑像素）：过小不可点、过大侵占桌面
const MIN_HEIGHT: u32 = 28;
const MAX_HEIGHT: u32 = 72;

/// 已知模块：时钟、媒体、性能、快捷入口；未知模块直接丢弃
const KNOWN_MODULES: [&str; 4] = ["clock", "media", "stats", "quick"];

fn default_position() -> String {
    "top".into()
}

fn default_height() -> u32 {
    36
}

fn default_modules() -> Vec<String> {
    KNOWN_MODULES.iter().map(|s| s.to_string()).collect()
}

fn default_auto_hide() -> bool {
    true
}

/// 顶部信息条持久化数据（topbar.json）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TopBarSettings {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    /// 默认关闭，避免首次启动改变用户桌面
    #[serde(default)]
    pub enabled: bool,
    /// top / bottom
    #[serde(default = "default_position")]
    pub position: String,
    /// 目标显示器（`primary` 或 display 注册表 id；空值按主屏处理）
    #[serde(default = "default_display_id")]
    pub display_id: String,
    /// 信息条高度（逻辑像素）
    #[serde(default = "default_height")]
    pub height: u32,
    /// 模块顺序（只保留已知模块）
    #[serde(default = "default_modules")]
    pub modules: Vec<String>,
    /// 全屏应用前台时自动隐藏
    #[serde(default = "default_auto_hide")]
    pub auto_hide_fullscreen: bool,
}

impl Default for TopBarSettings {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            enabled: false,
            position: default_position(),
            display_id: default_display_id(),
            height: default_height(),
            modules: default_modules(),
            auto_hide_fullscreen: default_auto_hide(),
        }
    }
}

/// 纯函数：校验并归一化配置，便于单测。
///
/// - 位置只接受 top / bottom；
/// - 高度钳位到 28..=72；
/// - 模块去空白、去未知项、按首次出现去重（保留用户顺序）；
/// - 显示器标识空白时回退主屏。
pub(crate) fn normalize_topbar(mut settings: TopBarSettings) -> TopBarSettings {
    settings.position = if settings.position == "bottom" {
        "bottom".into()
    } else {
        "top".into()
    };
    settings.height = settings.height.clamp(MIN_HEIGHT, MAX_HEIGHT);
    if settings.display_id.trim().is_empty() {
        settings.display_id = default_display_id();
    } else {
        settings.display_id = settings.display_id.trim().to_string();
    }

    let mut modules = Vec::new();
    for raw in settings.modules {
        let name = raw.trim();
        if KNOWN_MODULES.contains(&name) && !modules.iter().any(|m| m == name) {
            modules.push(name.to_string());
        }
    }
    settings.modules = modules;
    settings
}

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("topbar.json"))
        .map_err(|e| e.to_string())
}

/// 纯函数：读取指定路径；文件不存在或主/备均损坏时返回 None。
pub(crate) fn load_store_at(path: &std::path::Path) -> Option<TopBarSettings> {
    let mut settings: TopBarSettings = load_with_fallback(path)?;
    if settings.schema_version == 0 {
        settings.schema_version = 1;
    }
    Some(normalize_topbar(settings))
}

/// 纯函数：原子写入指定路径，写入前统一 schema 版本。
pub(crate) fn save_store_at(
    path: &std::path::Path,
    settings: &TopBarSettings,
) -> Result<TopBarSettings, String> {
    let mut next = normalize_topbar(settings.clone());
    next.schema_version = CURRENT_SCHEMA_VERSION;
    atomic_write(path, &next).map_err(|e| e.to_string())?;
    Ok(next)
}

// ---- 命令 ----

/// 读取顶部信息条配置；文件不存在时返回默认（关闭）。
pub fn load(app: &AppHandle) -> TopBarSettings {
    store_path(app)
        .ok()
        .and_then(|p| load_store_at(&p))
        .unwrap_or_default()
}

/// 读取顶部信息条配置；文件不存在时返回默认（关闭）。
#[tauri::command]
pub fn topbar_get(app: AppHandle) -> Result<TopBarSettings, String> {
    Ok(load(&app))
}

/// 全量保存顶部信息条配置：校验归一 → 原子写入 → 应用窗口状态 → 广播。
///
/// 配置只读模式下由 `with_config_write` 拒绝写入，前端负责回滚本地乐观状态。
#[tauri::command]
pub async fn topbar_save(app: AppHandle, config: TopBarSettings) -> Result<TopBarSettings, String> {
    let path = store_path(&app)?;
    let saved = with_config_write(|| save_store_at(&path, &config))?;
    // 开关/位置/显示器/高度变化即时生效：创建、显示或隐藏 chrome-0。
    // 建窗必须回主线程，否则会在主线程事件循环回调里等自己而卡死。
    let handle = app.clone();
    crate::window_assembly::on_main_thread(&app, move || {
        if let Err(e) = crate::chrome_window::refresh(&handle) {
            log::warn!("chrome window refresh failed: {e}");
        }
    });
    let _ = app.emit(TOPBAR_CHANGED, &saved);
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU32, Ordering};

    static SEQ: AtomicU32 = AtomicU32::new(0);

    fn unique_dir(name: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        let d = std::env::temp_dir().join(format!("lumina-topbar-{name}-{n}"));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn defaults_are_stable() {
        let s = TopBarSettings::default();
        assert!(!s.enabled);
        assert_eq!(s.position, "top");
        assert_eq!(s.display_id, "primary");
        assert_eq!(s.height, 36);
        assert_eq!(s.modules, vec!["clock", "media", "stats", "quick"]);
        assert!(s.auto_hide_fullscreen);
        assert_eq!(s.schema_version, CURRENT_SCHEMA_VERSION);
    }

    #[test]
    fn missing_fields_use_defaults() {
        // 手工编辑缺字段时，serde 必须补齐默认值；enabled 缺省为关闭
        let s: TopBarSettings = serde_json::from_str(r#"{"position":"bottom"}"#).unwrap();
        assert!(!s.enabled);
        assert_eq!(s.position, "bottom");
        assert_eq!(s.height, 36);
        assert_eq!(s.modules.len(), 4);
        assert!(s.auto_hide_fullscreen);
    }

    #[test]
    fn normalize_position_and_height() {
        let s = normalize_topbar(TopBarSettings {
            position: "left".into(),
            height: 500,
            ..TopBarSettings::default()
        });
        assert_eq!(s.position, "top");
        assert_eq!(s.height, MAX_HEIGHT);

        let s = normalize_topbar(TopBarSettings {
            position: "bottom".into(),
            height: 3,
            ..TopBarSettings::default()
        });
        assert_eq!(s.position, "bottom");
        assert_eq!(s.height, MIN_HEIGHT);
    }

    #[test]
    fn normalize_modules_filters_unknown_and_dedupes() {
        let s = normalize_topbar(TopBarSettings {
            modules: vec![
                " clock ".into(),
                "unknown".into(),
                "media".into(),
                "clock".into(),
                "".into(),
                "stats".into(),
            ],
            ..TopBarSettings::default()
        });
        assert_eq!(s.modules, vec!["clock", "media", "stats"]);
    }

    #[test]
    fn normalize_display_id_falls_back_to_primary() {
        let s = normalize_topbar(TopBarSettings {
            display_id: "  ".into(),
            ..TopBarSettings::default()
        });
        assert_eq!(s.display_id, "primary");
    }

    #[test]
    fn roundtrip_and_schema_version() {
        let dir = unique_dir("roundtrip");
        let p = dir.join("topbar.json");
        let saved = save_store_at(
            &p,
            &TopBarSettings {
                enabled: true,
                position: "bottom".into(),
                display_id: "disp-x".into(),
                height: 48,
                modules: vec!["clock".into(), "quick".into()],
                auto_hide_fullscreen: false,
                ..TopBarSettings::default()
            },
        )
        .unwrap();
        assert_eq!(saved.schema_version, CURRENT_SCHEMA_VERSION);

        let loaded = load_store_at(&p).unwrap();
        assert!(loaded.enabled);
        assert_eq!(loaded.position, "bottom");
        assert_eq!(loaded.display_id, "disp-x");
        assert_eq!(loaded.height, 48);
        assert_eq!(loaded.modules, vec!["clock", "quick"]);
        assert!(!loaded.auto_hide_fullscreen);

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn corrupt_file_returns_none() {
        let dir = unique_dir("corrupt");
        let p = dir.join("topbar.json");
        fs::write(&p, b"{{{bad json").unwrap();
        assert!(load_store_at(&p).is_none());
        fs::remove_dir_all(&dir).ok();
    }
}
