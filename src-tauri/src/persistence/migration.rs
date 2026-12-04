//! 配置迁移：v1 → v2。
//!
//! 规则（与 docs/planning/02-specifications.md 对齐）：
//! - 缺失版本号按 v1；高于当前版本 → 全局只读，不写回。
//! - 迁移前把现有配置文件与 `.bak` 复制到 `backups/pre-migration-v{版本}-{时间}`。
//! - 迁移失败恢复备份，并进入只读模式。
//! - 迁移幂等；每次只做数据转换，不访问网络、不触碰用户文件。

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::models::Settings;
use super::{ConfigStatus, CURRENT_SCHEMA_VERSION};

const SETTINGS_FILE: &str = "settings.json";
const CONTAINERS_FILE: &str = "containers.json";
const WIDGETS_FILE: &str = "widgets.json";
const CONFIG_FILES: [&str; 3] = [SETTINGS_FILE, CONTAINERS_FILE, WIDGETS_FILE];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ConfigKind {
    Settings,
    Containers,
    Widgets,
}

impl ConfigKind {
    fn file(self) -> &'static str {
        match self {
            Self::Settings => SETTINGS_FILE,
            Self::Containers => CONTAINERS_FILE,
            Self::Widgets => WIDGETS_FILE,
        }
    }
}

/// 应用启动时执行迁移，并把结果写入全局只读状态。
pub fn init(app: &AppHandle) -> ConfigStatus {
    let status = match app.path().app_data_dir() {
        Ok(dir) => migrate_dir(&dir),
        Err(e) => ConfigStatus {
            read_only: true,
            schema_version: CURRENT_SCHEMA_VERSION,
            reason: Some(format!("无法获取配置目录: {e}")),
            config_dir: None,
        },
    };
    if status.read_only {
        log::warn!(
            "config read-only: {:?} (dir={:?})",
            status.reason,
            status.config_dir
        );
    } else {
        log::info!(
            "config ready: schema_version={} dir={:?}",
            status.schema_version,
            status.config_dir
        );
    }
    super::set_config_status(status.clone());
    status
}

/// 可单测的迁移入口：只处理目录，不依赖 AppHandle / 全局状态。
pub fn migrate_dir(dir: &Path) -> ConfigStatus {
    let config_dir = Some(dir.display().to_string());
    if let Err(e) = fs::create_dir_all(dir) {
        return read_only(config_dir, format!("创建配置目录失败: {e}"));
    }

    let mut existing: Vec<(ConfigKind, Value, u32, bool)> = Vec::new();
    for kind in [
        ConfigKind::Settings,
        ConfigKind::Containers,
        ConfigKind::Widgets,
    ] {
        let path = dir.join(kind.file());
        if !path.exists() {
            continue;
        }
        let (value, from_bak) = match read_json_with_bak(&path) {
            Ok(v) => v,
            Err(e) => {
                return read_only(config_dir, format!("{} 读取失败: {e}", kind.file()));
            }
        };
        let version = version_of(&value);
        if version > CURRENT_SCHEMA_VERSION {
            return read_only(
                config_dir,
                format!(
                    "{} schema_version={} 高于当前版本 {}",
                    kind.file(),
                    version,
                    CURRENT_SCHEMA_VERSION
                ),
            );
        }
        existing.push((kind, value, version, from_bak));
    }

    if existing.is_empty() {
        return ConfigStatus {
            read_only: false,
            schema_version: CURRENT_SCHEMA_VERSION,
            reason: None,
            config_dir,
        };
    }

    let needs_migration = existing
        .iter()
        .any(|(_, _, v, _)| *v < CURRENT_SCHEMA_VERSION);
    let backup = if needs_migration {
        let min_version = existing.iter().map(|(_, _, v, _)| *v).min().unwrap_or(1);
        match backup_configs(dir, min_version) {
            Ok(p) => Some(p),
            Err(e) => return read_only(config_dir, format!("迁移前备份失败: {e}")),
        }
    } else {
        None
    };

    for (kind, mut value, version, from_bak) in existing {
        if version >= CURRENT_SCHEMA_VERSION {
            continue;
        }
        let mut current = version;
        while current < CURRENT_SCHEMA_VERSION {
            let migrated = match current {
                1 => migrate_v1_to_v2(kind, value),
                _ => Err(format!("没有 v{current} 的迁移实现")),
            };
            value = match migrated {
                Ok(v) => v,
                Err(e) => {
                    if let Some(p) = &backup {
                        restore_configs(dir, p);
                    }
                    return read_only(
                        config_dir,
                        format!("{} v{current}→v{} 迁移失败: {e}", kind.file(), current + 1),
                    );
                }
            };
            current += 1;
            set_version(&mut value, current);
        }
        // 主文件损坏、从 .bak 恢复时，先删掉损坏主文件再原子写，
        // 避免 atomic_write 把损坏内容覆盖到仍然有效的 .bak。
        if from_bak {
            let _ = fs::remove_file(dir.join(kind.file()));
        }
        if let Err(e) = super::atomic_write(dir.join(kind.file()), &value) {
            if let Some(p) = &backup {
                restore_configs(dir, p);
            }
            return read_only(config_dir, format!("{} 写回失败: {e}", kind.file()));
        }
        log::info!("migrated {} to v{}", kind.file(), CURRENT_SCHEMA_VERSION);
    }

    ConfigStatus {
        read_only: false,
        schema_version: CURRENT_SCHEMA_VERSION,
        reason: None,
        config_dir,
    }
}

fn read_only(config_dir: Option<String>, reason: String) -> ConfigStatus {
    ConfigStatus {
        read_only: true,
        schema_version: CURRENT_SCHEMA_VERSION,
        reason: Some(reason),
        config_dir,
    }
}

fn version_of(value: &Value) -> u32 {
    let raw = value
        .get("schema_version")
        .or_else(|| value.get("schemaVersion"))
        .and_then(Value::as_u64)
        .unwrap_or(1);
    if raw == 0 {
        1
    } else {
        raw as u32
    }
}

fn set_version(value: &mut Value, version: u32) {
    if let Some(obj) = value.as_object_mut() {
        obj.remove("schemaVersion");
        obj.insert("schema_version".into(), json!(version));
    }
}

fn read_json_with_bak(path: &Path) -> Result<(Value, bool), String> {
    if let Ok(bytes) = fs::read(path) {
        if let Ok(v) = serde_json::from_slice::<Value>(&bytes) {
            return Ok((v, false));
        }
    }
    let bak = bak_path(path);
    let bytes = fs::read(&bak).map_err(|e| format!("主文件与 .bak 均不可读: {e}"))?;
    let value =
        serde_json::from_slice::<Value>(&bytes).map_err(|e| format!(".bak 解析失败: {e}"))?;
    Ok((value, true))
}

fn bak_path(path: &Path) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(".bak");
    PathBuf::from(s)
}

fn backup_configs(dir: &Path, version: u32) -> Result<PathBuf, String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let backup = dir
        .join("backups")
        .join(format!("pre-migration-v{version}-{stamp}"));
    fs::create_dir_all(&backup).map_err(|e| e.to_string())?;
    for name in CONFIG_FILES {
        let src = dir.join(name);
        if src.exists() {
            fs::copy(&src, backup.join(name)).map_err(|e| e.to_string())?;
        }
        let src_bak = dir.join(format!("{name}.bak"));
        if src_bak.exists() {
            fs::copy(&src_bak, backup.join(format!("{name}.bak"))).map_err(|e| e.to_string())?;
        }
    }
    Ok(backup)
}

fn restore_configs(dir: &Path, backup: &Path) {
    for name in CONFIG_FILES {
        let src = backup.join(name);
        if src.exists() {
            let _ = fs::copy(&src, dir.join(name));
        }
        let src_bak = backup.join(format!("{name}.bak"));
        if src_bak.exists() {
            let _ = fs::copy(&src_bak, dir.join(format!("{name}.bak")));
        }
    }
}

fn migrate_v1_to_v2(kind: ConfigKind, value: Value) -> Result<Value, String> {
    match kind {
        ConfigKind::Settings => migrate_settings(value),
        ConfigKind::Containers => migrate_containers(value),
        ConfigKind::Widgets => migrate_widgets(value),
    }
}

fn migrate_settings(mut value: Value) -> Result<Value, String> {
    let obj = value
        .as_object_mut()
        .ok_or_else(|| "settings.json 根节点必须是对象".to_string())?;

    // 旧字段 theme → theme_mode；保留其它未知字段由 serde 忽略
    if !obj.contains_key("theme_mode") {
        if let Some(theme) = obj.remove("theme") {
            obj.insert("theme_mode".into(), theme);
        }
    } else {
        obj.remove("theme");
    }

    // 补齐 v2 缺省字段，不覆盖用户已有值
    let defaults = serde_json::to_value(Settings::default()).map_err(|e| e.to_string())?;
    if let Some(defaults) = defaults.as_object() {
        for (k, v) in defaults {
            if k == "schema_version" {
                continue;
            }
            obj.entry(k.clone()).or_insert_with(|| v.clone());
        }
    }

    // 类型错误会在这里暴露，触发回滚与只读保护；同时把空主题、越界透明度等
    // 旧值规范化后写回，避免 v2 文件里残留无效值。
    let parsed: Settings =
        serde_json::from_value(value).map_err(|e| format!("settings 校验失败: {e}"))?;
    serde_json::to_value(parsed.normalized()).map_err(|e| e.to_string())
}

fn migrate_containers(mut value: Value) -> Result<Value, String> {
    let obj = value
        .as_object_mut()
        .ok_or_else(|| "containers.json 根节点必须是对象".to_string())?;
    obj.entry("layout").or_insert_with(|| json!([]));
    obj.entry("groups").or_insert_with(|| json!([]));
    obj.entry("desktop_icons_hidden")
        .or_insert_with(|| json!(false));

    for key in ["layout", "groups"] {
        let arr = obj
            .get_mut(key)
            .and_then(Value::as_array_mut)
            .ok_or_else(|| format!("containers.{key} 必须是数组"))?;
        for item in arr {
            let item = item
                .as_object_mut()
                .ok_or_else(|| format!("containers.{key} 的元素必须是对象"))?;
            item.entry("display_id").or_insert_with(|| json!("primary"));
        }
    }

    validate_containers(&value)?;
    Ok(value)
}

fn migrate_widgets(mut value: Value) -> Result<Value, String> {
    let obj = value
        .as_object_mut()
        .ok_or_else(|| "widgets.json 根节点必须是对象".to_string())?;
    for key in ["widgets", "notes", "todos"] {
        obj.entry(key).or_insert_with(|| json!([]));
    }
    if let Some(arr) = obj.get_mut("widgets").and_then(Value::as_array_mut) {
        for item in arr {
            let item = item
                .as_object_mut()
                .ok_or_else(|| "widgets.widgets 的元素必须是对象".to_string())?;
            item.entry("display_id").or_insert_with(|| json!("primary"));
        }
    }
    validate_widgets(&value)?;
    Ok(value)
}

fn validate_containers(value: &Value) -> Result<(), String> {
    let layout = value
        .get("layout")
        .and_then(Value::as_array)
        .ok_or_else(|| "containers.layout 缺失".to_string())?;
    for e in layout {
        let o = e
            .as_object()
            .ok_or_else(|| "containers.layout 元素非法".to_string())?;
        if !o.get("path").map(Value::is_string).unwrap_or(false) {
            return Err("containers.layout.path 必须是字符串".into());
        }
    }
    let groups = value
        .get("groups")
        .and_then(Value::as_array)
        .ok_or_else(|| "containers.groups 缺失".to_string())?;
    for g in groups {
        let o = g
            .as_object()
            .ok_or_else(|| "containers.groups 元素非法".to_string())?;
        if !o.get("id").map(Value::is_string).unwrap_or(false) {
            return Err("containers.groups.id 必须是字符串".into());
        }
    }
    Ok(())
}

fn validate_widgets(value: &Value) -> Result<(), String> {
    let widgets = value
        .get("widgets")
        .and_then(Value::as_array)
        .ok_or_else(|| "widgets.widgets 缺失".to_string())?;
    for w in widgets {
        let o = w
            .as_object()
            .ok_or_else(|| "widgets.widgets 元素非法".to_string())?;
        for key in ["id", "kind"] {
            if !o.get(key).map(Value::is_string).unwrap_or(false) {
                return Err(format!("widgets.widgets.{key} 必须是字符串"));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static SEQ: AtomicU32 = AtomicU32::new(0);

    fn unique_dir(name: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        let d = std::env::temp_dir().join(format!("lumina-migration-{name}-{n}"));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn write(dir: &Path, name: &str, content: &str) {
        fs::write(dir.join(name), content).unwrap();
    }

    #[test]
    fn missing_files_are_writable() {
        let dir = unique_dir("missing");
        let status = migrate_dir(&dir);
        assert!(!status.read_only);
        assert_eq!(status.schema_version, CURRENT_SCHEMA_VERSION);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_v1_migrates_and_backs_up() {
        let dir = unique_dir("settings");
        write(
            &dir,
            "settings.json",
            r#"{"desktop_layer_enabled":true,"container_opacity":0.8,"theme":"dark","desktop_menu_enabled":true}"#,
        );
        let status = migrate_dir(&dir);
        assert!(!status.read_only, "{:?}", status.reason);
        let raw: Value =
            serde_json::from_slice(&fs::read(dir.join("settings.json")).unwrap()).unwrap();
        assert_eq!(raw["schema_version"], 2);
        assert_eq!(raw["theme_mode"], "dark");
        assert_eq!(raw["desktop_menu_enabled"], true);
        assert_eq!(raw["icon_opacity"], 1.0);
        assert!(raw.get("theme").is_none());
        let backups = fs::read_dir(dir.join("backups")).unwrap().count();
        assert_eq!(backups, 1, "应生成迁移前备份");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn empty_theme_and_zero_opacity_are_normalized() {
        let dir = unique_dir("normalize");
        write(
            &dir,
            "settings.json",
            r#"{"desktop_layer_enabled":true,"container_opacity":0.0,"theme":""}"#,
        );
        let status = migrate_dir(&dir);
        assert!(!status.read_only, "{:?}", status.reason);
        let raw: Value =
            serde_json::from_slice(&fs::read(dir.join("settings.json")).unwrap()).unwrap();
        assert_eq!(raw["theme_mode"], "dark");
        assert_eq!(raw["container_opacity"], 0.3);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn containers_v1_adds_display_id() {
        let dir = unique_dir("containers");
        write(
            &dir,
            "containers.json",
            r#"{"layout":[{"path":"a","x":1,"y":2}],"groups":[{"id":"g1","name":"G","item_paths":[]}],"desktop_icons_hidden":true}"#,
        );
        let status = migrate_dir(&dir);
        assert!(!status.read_only, "{:?}", status.reason);
        let raw: Value =
            serde_json::from_slice(&fs::read(dir.join("containers.json")).unwrap()).unwrap();
        assert_eq!(raw["schema_version"], 2);
        assert_eq!(raw["layout"][0]["display_id"], "primary");
        assert_eq!(raw["groups"][0]["display_id"], "primary");
        assert_eq!(raw["desktop_icons_hidden"], true);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn widgets_v1_preserves_notes_and_todos() {
        let dir = unique_dir("widgets");
        write(
            &dir,
            "widgets.json",
            r#"{"widgets":[{"id":"clock","kind":"clock","x":1,"y":2}],"notes":[{"id":"n1","x":0,"y":0,"w":1,"h":1,"text":"hi"}],"todos":[{"id":"t1","text":"do","done":false}]}"#,
        );
        let status = migrate_dir(&dir);
        assert!(!status.read_only, "{:?}", status.reason);
        let raw: Value =
            serde_json::from_slice(&fs::read(dir.join("widgets.json")).unwrap()).unwrap();
        assert_eq!(raw["schema_version"], 2);
        assert_eq!(raw["widgets"][0]["display_id"], "primary");
        assert_eq!(raw["notes"][0]["text"], "hi");
        assert_eq!(raw["todos"][0]["done"], false);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn future_version_is_read_only_and_untouched() {
        let dir = unique_dir("future");
        let original = r#"{"schema_version":99,"theme_mode":"dark"}"#;
        write(&dir, "settings.json", original);
        let status = migrate_dir(&dir);
        assert!(status.read_only);
        assert!(status.reason.unwrap().contains("高于当前版本"));
        assert_eq!(
            fs::read_to_string(dir.join("settings.json")).unwrap(),
            original
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_without_bak_is_read_only() {
        let dir = unique_dir("corrupt");
        write(&dir, "settings.json", "{{{garbage");
        let status = migrate_dir(&dir);
        assert!(status.read_only);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_main_recovers_from_bak() {
        let dir = unique_dir("bak");
        write(&dir, "settings.json", "{{{garbage");
        write(
            &dir,
            "settings.json.bak",
            r#"{"desktop_layer_enabled":true,"theme":"light"}"#,
        );
        let status = migrate_dir(&dir);
        assert!(!status.read_only, "{:?}", status.reason);
        let raw: Value =
            serde_json::from_slice(&fs::read(dir.join("settings.json")).unwrap()).unwrap();
        assert_eq!(raw["theme_mode"], "light");
        let bak: Value = serde_json::from_slice(
            &fs::read(dir.join("settings.json.bak")).expect("迁移后 .bak 应仍可用"),
        )
        .unwrap();
        assert_eq!(bak["theme"], "light");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn second_run_is_idempotent() {
        let dir = unique_dir("idempotent");
        write(
            &dir,
            "settings.json",
            r#"{"desktop_layer_enabled":true,"theme":"dark"}"#,
        );
        let first = migrate_dir(&dir);
        assert!(!first.read_only);
        let backups_after_first = fs::read_dir(dir.join("backups")).unwrap().count();
        let second = migrate_dir(&dir);
        assert!(!second.read_only);
        assert_eq!(
            fs::read_dir(dir.join("backups")).unwrap().count(),
            backups_after_first,
            "第二次不应重复备份"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_shape_triggers_rollback() {
        let dir = unique_dir("rollback");
        write(
            &dir,
            "settings.json",
            r#"{"desktop_layer_enabled":true,"theme":"dark"}"#,
        );
        write(&dir, "containers.json", r#"{"layout":"not-an-array"}"#);
        let status = migrate_dir(&dir);
        assert!(status.read_only);
        let raw: Value =
            serde_json::from_slice(&fs::read(dir.join("settings.json")).unwrap()).unwrap();
        assert_eq!(raw.get("schema_version"), None, "失败后应恢复 v1 原文");
        let _ = fs::remove_dir_all(&dir);
    }
}
