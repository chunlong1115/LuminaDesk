//! Dock 命令：固定项与开关持久化（dock.json 为唯一数据源）。
//!
//! 与 `containers.json` 一致：Rust 单写者，前端各窗口通过
//! `lumina://dock-changed` 事件收敛。`dock.json` 是独立新增文件，
//! 不参与 settings/widgets/containers 的 schema 升级。

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::persistence::{
    atomic_write, default_schema_version, load_with_fallback, with_config_write,
    CURRENT_SCHEMA_VERSION,
};

/// Dock 配置变更广播（Rust → 所有窗口）
pub const DOCK_CHANGED: &str = "lumina://dock-changed";

/// 固定项数量上限：异常配置不允许无限撑大 Dock
const MAX_DOCK_ITEMS: usize = 64;

fn default_enabled() -> bool {
    true
}

fn default_icon_size() -> u32 {
    44
}

fn default_magnification() -> bool {
    true
}

/// Dock 持久化数据（dock.json）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DockStore {
    /// 配置版本；新文件缺失时按 v1 读取，保存时统一写当前版本
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub items: Vec<String>,
    /// 是否已用桌面图标播种过（只自动播种一次）
    #[serde(default)]
    pub initialized: bool,
    #[serde(default)]
    pub auto_hide: bool,
    /// 图标尺寸：40 / 44 / 48
    #[serde(default = "default_icon_size")]
    pub icon_size: u32,
    /// 悬停磁吸放大
    #[serde(default = "default_magnification")]
    pub magnification: bool,
    /// 悬浮模式：浮于普通窗口之上（chrome-0）；false = 桌面带模式
    #[serde(default)]
    pub floating: bool,
}

impl Default for DockStore {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            enabled: true,
            items: Vec::new(),
            initialized: false,
            auto_hide: false,
            icon_size: default_icon_size(),
            magnification: true,
            floating: false,
        }
    }
}

// ---- 内部工具 ----

/// 图标尺寸只接受三档；异常值就近归一，避免 UI 与命中计算出现非预期尺寸
fn normalize_icon_size(size: u32) -> u32 {
    match size {
        0..=41 => 40,
        42..=45 => 44,
        _ => 48,
    }
}

/// Windows 路径去重键：大小写不敏感，忽略尾部多余分隔符（保留 `C:\` 这类根路径）
fn path_key(path: &str) -> String {
    let trimmed = path.trim();
    let normalized = if trimmed.len() > 3 {
        trimmed.trim_end_matches(['\\', '/'])
    } else {
        trimmed
    };
    normalized.to_lowercase()
}

/// 纯函数：校验并归一化 Dock 配置，便于单测。
///
/// - 去除空白/空路径；
/// - 按 Windows 语义去重（保留首次出现）；
/// - 截断到 `MAX_DOCK_ITEMS`；
/// - 有固定项即视为已初始化，避免再次播种；
/// - 图标尺寸归一到 40/44/48。
pub(crate) fn normalize_dock(mut store: DockStore) -> DockStore {
    let mut seen = std::collections::HashSet::new();
    let mut items = Vec::new();
    for raw in store.items {
        let path = raw.trim().to_string();
        if path.is_empty() {
            continue;
        }
        let key = path_key(&path);
        if key.is_empty() || !seen.insert(key) {
            continue;
        }
        items.push(path);
        if items.len() >= MAX_DOCK_ITEMS {
            break;
        }
    }
    store.items = items;
    store.initialized = store.initialized || !store.items.is_empty();
    store.icon_size = normalize_icon_size(store.icon_size);
    store
}

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("dock.json"))
        .map_err(|e| e.to_string())
}

/// 纯函数：读取指定路径；文件不存在或主/备均损坏时返回 None。
pub(crate) fn load_store_at(path: &std::path::Path) -> Option<DockStore> {
    let mut store: DockStore = load_with_fallback(path)?;
    if store.schema_version == 0 {
        store.schema_version = 1;
    }
    Some(normalize_dock(store))
}

/// 纯函数：原子写入指定路径，写入前统一 schema 版本。
pub(crate) fn save_store_at(
    path: &std::path::Path,
    store: &DockStore,
) -> Result<DockStore, String> {
    let mut next = normalize_dock(store.clone());
    next.schema_version = CURRENT_SCHEMA_VERSION;
    atomic_write(path, &next).map_err(|e| e.to_string())?;
    Ok(next)
}

// ---- 命令 ----

/// 读取 Dock 配置；文件不存在/损坏时返回默认值。
pub fn load(app: &AppHandle) -> DockStore {
    store_path(app)
        .ok()
        .and_then(|p| load_store_at(&p))
        .unwrap_or_default()
}

/// 读取 Dock 配置；None 表示文件不存在或不可读。
///
/// 前端据此决定是否导入旧 localStorage：只有远端为空时才迁移，
/// 避免覆盖已有的 dock.json。
#[tauri::command]
pub fn dock_get(app: AppHandle) -> Result<Option<DockStore>, String> {
    Ok(store_path(&app).ok().and_then(|p| load_store_at(&p)))
}

/// 全量保存 Dock 配置：校验归一 → 原子写入 → 应用窗口状态 → 广播。
///
/// 配置只读模式下由 `with_config_write` 拒绝写入，前端负责回滚本地乐观状态。
#[tauri::command]
pub async fn dock_save(app: AppHandle, config: DockStore) -> Result<DockStore, String> {
    let path = store_path(&app)?;
    let saved = with_config_write(|| save_store_at(&path, &config))?;
    // 悬浮模式/启用状态变化会影响 chrome-0 的存续与显示。
    // 建窗必须回主线程，否则会在主线程事件循环回调里等自己而卡死。
    let handle = app.clone();
    crate::window_assembly::on_main_thread(&app, move || {
        if let Err(e) = crate::chrome_window::refresh(&handle) {
            log::warn!("chrome window refresh failed: {e}");
        }
    });
    let _ = app.emit(DOCK_CHANGED, &saved);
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
        let d = std::env::temp_dir().join(format!("lumina-dock-{name}-{n}"));
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn item(path: &str) -> String {
        path.to_string()
    }

    #[test]
    fn defaults_are_stable() {
        let s = DockStore::default();
        assert!(s.enabled);
        assert!(s.items.is_empty());
        assert!(!s.initialized);
        assert!(!s.auto_hide);
        assert_eq!(s.icon_size, 44);
        assert!(s.magnification);
        assert!(!s.floating);
        assert_eq!(s.schema_version, CURRENT_SCHEMA_VERSION);
    }

    #[test]
    fn missing_fields_use_defaults() {
        // 旧文件或手工编辑缺字段时，serde 必须补齐默认值
        let s: DockStore = serde_json::from_str(r#"{"items":["C:\\a.lnk"]}"#).unwrap();
        assert!(s.enabled);
        assert_eq!(s.items, vec!["C:\\a.lnk"]);
        assert!(!s.auto_hide);
        assert_eq!(s.icon_size, 44);
        assert!(s.magnification);
        assert!(!s.floating);
    }

    #[test]
    fn normalize_dedupes_windows_paths() {
        let s = normalize_dock(DockStore {
            items: vec![
                item("C:\\Tools\\"),
                item("c:\\tools"),
                item("  "),
                item("C:\\Tools\\App.lnk"),
                item("C:\\Tools\\App.lnk"),
            ],
            ..DockStore::default()
        });
        assert_eq!(s.items, vec!["C:\\Tools\\", "C:\\Tools\\App.lnk"]);
        assert!(s.initialized);
    }

    #[test]
    fn normalize_caps_item_count() {
        let items = (0..100).map(|i| format!("C:\\App{i}.lnk")).collect();
        let s = normalize_dock(DockStore {
            items,
            ..DockStore::default()
        });
        assert_eq!(s.items.len(), MAX_DOCK_ITEMS);
    }

    #[test]
    fn normalize_icon_size_to_three_steps() {
        assert_eq!(normalize_icon_size(0), 40);
        assert_eq!(normalize_icon_size(40), 40);
        assert_eq!(normalize_icon_size(41), 40);
        assert_eq!(normalize_icon_size(42), 44);
        assert_eq!(normalize_icon_size(44), 44);
        assert_eq!(normalize_icon_size(45), 44);
        assert_eq!(normalize_icon_size(46), 48);
        assert_eq!(normalize_icon_size(999), 48);
    }

    #[test]
    fn initialized_follows_non_empty_items() {
        let s = normalize_dock(DockStore {
            items: vec!["C:\\a.lnk".into()],
            initialized: false,
            ..DockStore::default()
        });
        assert!(s.initialized);
        // 用户主动清空后仍保留 initialized=true，避免再次播种
        let s = normalize_dock(DockStore {
            items: Vec::new(),
            initialized: true,
            ..DockStore::default()
        });
        assert!(s.initialized);
    }

    #[test]
    fn roundtrip_and_schema_version() {
        let dir = unique_dir("roundtrip");
        let p = dir.join("dock.json");
        let saved = save_store_at(
            &p,
            &DockStore {
                items: vec!["C:\\a.lnk".into()],
                initialized: true,
                icon_size: 48,
                magnification: false,
                floating: true,
                auto_hide: true,
                enabled: false,
                ..DockStore::default()
            },
        )
        .unwrap();
        assert_eq!(saved.schema_version, CURRENT_SCHEMA_VERSION);

        let loaded = load_store_at(&p).unwrap();
        assert_eq!(loaded.items, vec!["C:\\a.lnk"]);
        assert!(!loaded.enabled);
        assert!(loaded.auto_hide);
        assert_eq!(loaded.icon_size, 48);
        assert!(!loaded.magnification);
        assert!(loaded.floating);

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn corrupt_file_returns_none() {
        let dir = unique_dir("corrupt");
        let p = dir.join("dock.json");
        fs::write(&p, b"{{{bad json").unwrap();
        assert!(load_store_at(&p).is_none());
        fs::remove_dir_all(&dir).ok();
    }
}
