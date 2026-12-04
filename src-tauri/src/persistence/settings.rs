//! settings.json 的读取、校验、补丁合并与原子写入。
//! 所有写操作由 `persistence::with_config_write` 串行化，并在只读模式下拒绝。

use std::path::{Path, PathBuf};

use serde_json::Value;
use tauri::{AppHandle, Manager};

use super::models::Settings;
use super::{
    atomic_write, guard_write, load_with_fallback, with_config_write, CURRENT_SCHEMA_VERSION,
};

pub fn path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("settings.json"))
        .map_err(|e| e.to_string())
}

/// 纯函数：读取 + 校验；缺失/损坏回退默认值（可单测）
pub fn load_from(path: &Path) -> Settings {
    load_with_fallback::<_, Settings>(path)
        .unwrap_or_default()
        .normalized()
}

pub fn load(app: &AppHandle) -> Settings {
    path(app).ok().map(|p| load_from(&p)).unwrap_or_default()
}

/// 纯函数：写入前统一版本号并校验（可单测）
pub fn save_to(path: &Path, settings: &Settings) -> Result<(), String> {
    let mut s = settings.clone().normalized();
    s.schema_version = CURRENT_SCHEMA_VERSION;
    atomic_write(path, &s).map_err(|e| e.to_string())
}

pub fn save(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    guard_write()?;
    let p = path(app)?;
    save_to(&p, settings)
}

/// 合并补丁：只接受对象；未知字段由 serde 忽略；schema_version 由应用强制覆盖
pub fn apply_patch(base: &Settings, patch: Value) -> Result<Settings, String> {
    let obj = patch
        .as_object()
        .ok_or_else(|| "settings patch 必须是对象".to_string())?;
    let mut value = serde_json::to_value(base).map_err(|e| e.to_string())?;
    let target = value
        .as_object_mut()
        .ok_or_else(|| "settings 序列化异常".to_string())?;
    for (k, v) in obj {
        target.insert(k.clone(), v.clone());
    }
    let mut next: Settings = serde_json::from_value(value).map_err(|e| e.to_string())?;
    next.schema_version = CURRENT_SCHEMA_VERSION;
    Ok(next.normalized())
}

/// 事务式补丁：读 → 合并 → 校验 → 写，全程持有单写者锁
pub fn patch(app: &AppHandle, patch: Value) -> Result<Settings, String> {
    with_config_write(|| {
        let current = load(app);
        let next = apply_patch(&current, patch)?;
        save(app, &next)?;
        Ok(next)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::models::DEFAULT_ACCENT;
    use std::sync::atomic::{AtomicU32, Ordering};

    static SEQ: AtomicU32 = AtomicU32::new(0);

    fn unique_dir(name: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        let d = std::env::temp_dir().join(format!("lumina-settings-{name}-{n}"));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn missing_file_uses_current_defaults() {
        let dir = unique_dir("missing");
        let s = load_from(&dir.join("settings.json"));
        assert_eq!(s.schema_version, CURRENT_SCHEMA_VERSION);
        assert!(s.desktop_layer_enabled);
        assert_eq!(s.container_opacity, 1.0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_sets_current_version_and_roundtrips() {
        let dir = unique_dir("roundtrip");
        let p = dir.join("settings.json");
        let s = Settings {
            schema_version: 1,
            theme_mode: "light".into(),
            font_size: 14,
            ..Default::default()
        };
        save_to(&p, &s).unwrap();
        let loaded = load_from(&p);
        assert_eq!(loaded.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(loaded.theme_mode, "light");
        assert_eq!(loaded.font_size, 14);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn patch_merges_known_fields_and_ignores_unknown() {
        let base = Settings {
            theme_mode: "dark".into(),
            ..Default::default()
        };
        let next = apply_patch(
            &base,
            serde_json::json!({
                "theme_mode": "light",
                "icon_opacity": 0.5,
                "not_a_real_field": 42,
                "schema_version": 1
            }),
        )
        .unwrap();
        assert_eq!(next.theme_mode, "light");
        assert_eq!(next.icon_opacity, 0.5);
        assert_eq!(next.schema_version, CURRENT_SCHEMA_VERSION);
    }

    #[test]
    fn patch_clamps_invalid_values() {
        let base = Settings::default();
        let next = apply_patch(
            &base,
            serde_json::json!({
                "accent_color": "not-a-color",
                "container_opacity": 9.0,
                "grid_width": 1
            }),
        )
        .unwrap();
        assert_eq!(next.accent_color, DEFAULT_ACCENT);
        assert_eq!(next.container_opacity, 1.0);
        assert_eq!(next.grid_width, 40);
    }

    #[test]
    fn patch_rejects_non_object() {
        let base = Settings::default();
        assert!(apply_patch(&base, serde_json::json!([1, 2, 3])).is_err());
    }

    #[test]
    fn corrupt_file_falls_back_to_bak() {
        let dir = unique_dir("corrupt");
        let p = dir.join("settings.json");
        let first = Settings {
            theme_mode: "dark".into(),
            ..Default::default()
        };
        save_to(&p, &first).unwrap();
        let second = Settings {
            theme_mode: "light".into(),
            ..Default::default()
        };
        save_to(&p, &second).unwrap();
        std::fs::write(&p, b"{{{garbage").unwrap();
        let loaded = load_from(&p);
        assert_eq!(loaded.theme_mode, "dark", "应回退 .bak 的第一版");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
