//! 组件管理器持久化与 CRUD 命令（widgets.json）。
//! 写路径：invoke → 内存修改 → atomic_write 落盘（损坏回退 .bak）→ emit 广播
//! （管理页改配置 → 容器/浮层窗口重渲染）。便签/待办为单窗口编辑，不广播。
//! 纯函数（默认布局/校验/增删）下沉便于单测，命令层只做读写与分发。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::persistence::{
    atomic_write, default_display_id, load_with_fallback, with_config_write, CURRENT_SCHEMA_VERSION,
};

/// 盒子尺寸上下限（逻辑像素；与前端 lib/widgetLayout.ts 对齐）
pub const MIN_WIDGET_W: i32 = 160;
pub const MIN_WIDGET_H: i32 = 96;
pub const MAX_WIDGET_SIZE: i32 = 4000;

/// 单卡外观覆盖（空字段表示跟随全局外观；全部为可选增量字段，
/// 旧 widgets.json 无该对象时 serde 补默认值，不需要版本迁移）
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct WidgetStyle {
    /// 强调色（#RRGGBB；前端转 r,g,b 三元组供 rgba(var(--accent), a) 使用）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent_color: Option<String>,
    /// 文字色（#RRGGBB）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_color: Option<String>,
    /// 字体族；空串按未设置处理
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
    /// 材质：glass / solid / none；未设置 = 跟随全局毛玻璃
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub material: Option<String>,
    /// 圆角（逻辑像素，0-32）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<u32>,
    /// 整体不透明度（0-100，100 = 完全不透明）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<u32>,
}

/// 组件配置（kind 与前端 WidgetKind 对齐；x/y/w/h 为浮层逻辑坐标/尺寸）
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct WidgetConfig {
    pub id: String,
    pub kind: String,
    pub x: i32,
    pub y: i32,
    /// 盒子宽高（旧 widgets.json 无此字段 → serde 补 0，加载时按 kind 回填默认）
    #[serde(default)]
    pub w: i32,
    #[serde(default)]
    pub h: i32,
    /// 折叠为胶囊态
    #[serde(default)]
    pub collapsed: bool,
    /// 锁定位置/尺寸（防误拖动；仍可折叠）
    #[serde(default)]
    pub locked: bool,
    /// 用户自定义名称（空时按 kind 显示默认标签；serde default 保证旧配置向后兼容）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// 所属显示器（v2 新增；旧数据迁移为 primary）
    #[serde(default = "crate::persistence::default_display_id")]
    pub display_id: String,
    /// 单卡外观覆盖；空对象表示全部跟随全局
    #[serde(default)]
    pub style: WidgetStyle,
}

/// 便签（w/h 为逻辑尺寸，缩放范围由前端 clampNoteSize 钳制）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct NoteItem {
    pub id: String,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub text: String,
}

/// 待办
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TodoItem {
    pub id: String,
    pub text: String,
    pub done: bool,
}

/// 组件持久化数据（widgets.json）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WidgetStore {
    /// 配置版本；旧文件缺省按 1 处理
    #[serde(default = "crate::persistence::default_schema_version")]
    pub schema_version: u32,
    pub widgets: Vec<WidgetConfig>,
    pub notes: Vec<NoteItem>,
    pub todos: Vec<TodoItem>,
}

impl Default for WidgetStore {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            widgets: Vec::new(),
            notes: Vec::new(),
            todos: Vec::new(),
        }
    }
}

/// widgets 配置变更广播（跨窗口：管理页改 → 容器/浮层重渲染）
pub const WIDGETS_CHANGED: &str = "lumina://widgets-changed";

/// 合法组件类型（与前端 WidgetKind 对齐）
pub const VALID_KINDS: [&str; 7] = [
    "clock", "date", "cpuMem", "notes", "todo", "music", "weather",
];

/// 各类型默认盒子尺寸（逻辑像素；与前端 defaultWidgetSize 对齐）
pub(crate) fn default_size(kind: &str) -> (i32, i32) {
    match kind {
        "clock" => (200, 96),
        "date" => (300, 360),
        "cpuMem" => (240, 160),
        "notes" => (300, 240),
        "music" => (280, 176),
        "weather" => (280, 220),
        _ => (280, 360), // todo 及未知类型兜底
    }
}

/// 默认六组件布局（与前端 DEFAULT_WIDGETS 对齐；文件缺失时回退）
pub(crate) fn default_widgets() -> Vec<WidgetConfig> {
    [
        ("clock", 1696, 24),
        ("date", 1604, 128),
        ("cpuMem", 1624, 496),
        ("notes", 1300, 340),
        ("todo", 1616, 664),
        ("music", 1300, 592),
    ]
    .into_iter()
    .map(|(kind, x, y)| {
        let (w, h) = default_size(kind);
        WidgetConfig {
            id: kind.to_string(),
            kind: kind.to_string(),
            x,
            y,
            w,
            h,
            collapsed: false,
            locked: false,
            name: None,
            display_id: default_display_id(),
            style: WidgetStyle::default(),
        }
    })
    .collect()
}

/// 组件类型校验
pub(crate) fn is_valid_kind(kind: &str) -> bool {
    VALID_KINDS.contains(&kind)
}

// ---- 纯函数：列表增删（命令层复用，可单测） ----

pub(crate) fn upsert_widget(list: &[WidgetConfig], cfg: &WidgetConfig) -> Vec<WidgetConfig> {
    // 时钟全局唯一：写入新的 clock 时移除其它 clock 实例（含旧默认 id "clock"）
    let mut out: Vec<WidgetConfig> = if cfg.kind == "clock" {
        list.iter()
            .filter(|w| w.kind != "clock" || w.id == cfg.id)
            .cloned()
            .collect()
    } else {
        list.to_vec()
    };
    match out.iter_mut().find(|w| w.id == cfg.id) {
        Some(slot) => *slot = cfg.clone(),
        None => out.push(cfg.clone()),
    }
    out
}

pub(crate) fn remove_widget(list: &[WidgetConfig], id: &str) -> Vec<WidgetConfig> {
    list.iter().filter(|w| w.id != id).cloned().collect()
}

pub(crate) fn upsert_note(list: &[NoteItem], note: &NoteItem) -> Vec<NoteItem> {
    let mut out = list.to_vec();
    match out.iter_mut().find(|n| n.id == note.id) {
        Some(slot) => *slot = note.clone(),
        None => out.push(note.clone()),
    }
    out
}

pub(crate) fn remove_note(list: &[NoteItem], id: &str) -> Vec<NoteItem> {
    list.iter().filter(|n| n.id != id).cloned().collect()
}

pub(crate) fn upsert_todo(list: &[TodoItem], todo: &TodoItem) -> Vec<TodoItem> {
    let mut out = list.to_vec();
    match out.iter_mut().find(|t| t.id == todo.id) {
        Some(slot) => *slot = todo.clone(),
        None => out.push(todo.clone()),
    }
    out
}

pub(crate) fn remove_todo(list: &[TodoItem], id: &str) -> Vec<TodoItem> {
    list.iter().filter(|t| t.id != id).cloned().collect()
}

// ---- 内部工具 ----

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("widgets.json"))
        .map_err(|e| e.to_string())
}

/// 纯函数：读取（缺失/损坏 → None，默认值由调用方决定）——可单测
pub(crate) fn load_store_at(path: &Path) -> Option<WidgetStore> {
    load_with_fallback(path)
}

/// 纯函数：原子写入——可单测
pub(crate) fn save_store_at(path: &Path, store: &WidgetStore) -> Result<(), String> {
    let mut next = store.clone();
    next.schema_version = CURRENT_SCHEMA_VERSION;
    atomic_write(path, &next).map_err(|e| e.to_string())
}

/// 单卡外观校验：非法值回退为「跟随全局」（None），数值钳位到安全范围。
pub(crate) fn normalize_style(style: WidgetStyle) -> WidgetStyle {
    WidgetStyle {
        accent_color: style.accent_color.and_then(normalize_hex_color),
        text_color: style.text_color.and_then(normalize_hex_color),
        font_family: style.font_family.and_then(|f| {
            let f = f.trim().chars().take(128).collect::<String>();
            if f.is_empty() {
                None
            } else {
                Some(f)
            }
        }),
        material: style.material.and_then(|m| match m.as_str() {
            "glass" | "solid" | "none" => Some(m),
            _ => None,
        }),
        radius: style.radius.map(|r| r.min(32)),
        opacity: style.opacity.map(|o| o.min(100)),
    }
}

/// `#RRGGBB` 校验；大小写不敏感，统一保留原输入格式
fn normalize_hex_color(v: String) -> Option<String> {
    let s = v.trim();
    let bytes = s.as_bytes();
    if bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit()) {
        Some(s.to_string())
    } else {
        None
    }
}

/// 旧配置尺寸回填（w/h 缺失为 0）+ 上下限钳位
pub(crate) fn normalize_widget(mut cfg: WidgetConfig) -> WidgetConfig {
    let (dw, dh) = default_size(&cfg.kind);
    if cfg.w <= 0 {
        cfg.w = dw;
    }
    if cfg.h <= 0 {
        cfg.h = dh;
    }
    cfg.w = cfg.w.clamp(MIN_WIDGET_W, MAX_WIDGET_SIZE);
    cfg.h = cfg.h.clamp(MIN_WIDGET_H, MAX_WIDGET_SIZE);
    if cfg.display_id.trim().is_empty() {
        cfg.display_id = default_display_id();
    }
    cfg.style = normalize_style(cfg.style);
    cfg
}

/// 文件缺失/损坏 → 默认六组件 + 空便签/待办（组件配置的语义默认）。
/// 旧版（无 w/h，格子改版前）布局整体迁移到新默认布局：旧坐标/尺寸在盒子
/// 观感下会互相重叠，一次性重置比逐个回填更干净（便签/待办不受影响）。
pub(crate) fn load_or_default(path: &Path) -> WidgetStore {
    load_store_at(path)
        .map(|mut s| {
            if s.schema_version == 0 {
                s.schema_version = 1;
            }
            let legacy = s.widgets.iter().any(|w| w.w <= 0 || w.h <= 0);
            let normalized = if legacy {
                default_widgets()
            } else {
                s.widgets
                    .into_iter()
                    .filter(|w| is_valid_kind(&w.kind)) // 清理已移除类型（如仅频谱组件）
                    .map(normalize_widget)
                    .collect()
            };
            // 时钟唯一：历史重复时钟只保留首个
            let mut seen_clock = false;
            s.widgets = normalized
                .into_iter()
                .filter(|w| {
                    if w.kind == "clock" {
                        if seen_clock {
                            return false;
                        }
                        seen_clock = true;
                    }
                    true
                })
                .collect();
            s
        })
        .unwrap_or_else(|| WidgetStore {
            widgets: default_widgets(),
            ..Default::default()
        })
}

// ---- 组件配置命令 ----

#[tauri::command]
pub fn widgets_list(app: AppHandle) -> Vec<WidgetConfig> {
    store_path(&app)
        .ok()
        .map(|p| load_or_default(&p).widgets)
        .unwrap_or_else(default_widgets)
}

#[tauri::command]
pub fn widgets_upsert(app: AppHandle, config: WidgetConfig) -> Result<Vec<WidgetConfig>, String> {
    let config = normalize_widget(config);
    if !is_valid_kind(&config.kind) {
        return Err(format!("unknown widget kind: {}", config.kind));
    }
    with_config_write(|| {
        let p = store_path(&app)?;
        let mut store = load_or_default(&p);
        store.widgets = upsert_widget(&store.widgets, &config);
        save_store_at(&p, &store)?;
        let widgets = store.widgets;
        let _ = app.emit(WIDGETS_CHANGED, widgets.clone());
        Ok(widgets)
    })
}

#[tauri::command]
pub fn widgets_remove(app: AppHandle, id: String) -> Result<Vec<WidgetConfig>, String> {
    with_config_write(|| {
        let p = store_path(&app)?;
        let mut store = load_or_default(&p);
        store.widgets = remove_widget(&store.widgets, &id);
        save_store_at(&p, &store)?;
        let widgets = store.widgets;
        let _ = app.emit(WIDGETS_CHANGED, widgets.clone());
        Ok(widgets)
    })
}

// ---- 便签命令（单窗口编辑，不广播） ----

#[tauri::command]
pub fn notes_list(app: AppHandle) -> Vec<NoteItem> {
    store_path(&app)
        .ok()
        .and_then(|p| load_store_at(&p))
        .map(|s| s.notes)
        .unwrap_or_default()
}

#[tauri::command]
pub fn notes_upsert(app: AppHandle, note: NoteItem) -> Result<Vec<NoteItem>, String> {
    with_config_write(|| {
        let p = store_path(&app)?;
        let mut store = load_store_at(&p).unwrap_or_default();
        store.notes = upsert_note(&store.notes, &note);
        save_store_at(&p, &store)?;
        Ok(store.notes)
    })
}

#[tauri::command]
pub fn notes_remove(app: AppHandle, id: String) -> Result<Vec<NoteItem>, String> {
    with_config_write(|| {
        let p = store_path(&app)?;
        let mut store = load_store_at(&p).unwrap_or_default();
        store.notes = remove_note(&store.notes, &id);
        save_store_at(&p, &store)?;
        Ok(store.notes)
    })
}

// ---- 待办命令（单窗口编辑，不广播） ----

#[tauri::command]
pub fn todos_list(app: AppHandle) -> Vec<TodoItem> {
    store_path(&app)
        .ok()
        .and_then(|p| load_store_at(&p))
        .map(|s| s.todos)
        .unwrap_or_default()
}

#[tauri::command]
pub fn todos_upsert(app: AppHandle, todo: TodoItem) -> Result<Vec<TodoItem>, String> {
    with_config_write(|| {
        let p = store_path(&app)?;
        let mut store = load_store_at(&p).unwrap_or_default();
        store.todos = upsert_todo(&store.todos, &todo);
        save_store_at(&p, &store)?;
        Ok(store.todos)
    })
}

#[tauri::command]
pub fn todos_remove(app: AppHandle, id: String) -> Result<Vec<TodoItem>, String> {
    with_config_write(|| {
        let p = store_path(&app)?;
        let mut store = load_store_at(&p).unwrap_or_default();
        store.todos = remove_todo(&store.todos, &id);
        save_store_at(&p, &store)?;
        Ok(store.todos)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static SEQ: AtomicU32 = AtomicU32::new(0);

    /// 每个测试独立的子目录（测试并行运行，禁止共享目录）。
    /// 目录名确定性复用 → 先清上次异常中断的残留，再创建
    fn unique_dir(name: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        let d = std::env::temp_dir().join(format!("lumina-widgets-{name}-{n}"));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn cfg(kind: &str, x: i32, y: i32) -> WidgetConfig {
        let (w, h) = default_size(kind);
        WidgetConfig {
            id: kind.to_string(),
            kind: kind.to_string(),
            x,
            y,
            w,
            h,
            collapsed: false,
            locked: false,
            name: None,
            display_id: default_display_id(),
            style: WidgetStyle::default(),
        }
    }

    fn note(id: &str, text: &str) -> NoteItem {
        NoteItem {
            id: id.to_string(),
            x: 0,
            y: 0,
            w: 160,
            h: 120,
            text: text.to_string(),
        }
    }

    fn todo(id: &str, text: &str) -> TodoItem {
        TodoItem {
            id: id.to_string(),
            text: text.to_string(),
            done: false,
        }
    }

    #[test]
    fn default_widgets_shape() {
        let ws = default_widgets();
        assert_eq!(ws.len(), 6);
        assert_eq!(ws[0], cfg("clock", 1696, 24));
        assert_eq!(ws[1], cfg("date", 1604, 128));
        assert_eq!(ws[2], cfg("cpuMem", 1624, 496));
        assert_eq!(ws[3], cfg("notes", 1300, 340));
        assert_eq!(ws[4], cfg("todo", 1616, 664));
        assert_eq!(ws[5], cfg("music", 1300, 592));
        // id 与 kind 一致（默认组件）
        assert!(ws.iter().all(|w| w.id == w.kind));
    }

    #[test]
    fn normalize_fills_missing_size() {
        // 旧配置无 w/h（serde 默认 0）→ 按 kind 回填
        let old = WidgetConfig {
            id: "clock".into(),
            kind: "clock".into(),
            x: 0,
            y: 0,
            w: 0,
            h: 0,
            collapsed: false,
            locked: false,
            name: None,
            display_id: default_display_id(),
            style: WidgetStyle::default(),
        };
        assert_eq!(normalize_widget(old), cfg("clock", 0, 0));
        // 过小 → 下限；过大 → 上限
        let tiny = WidgetConfig {
            w: 10,
            h: 10,
            ..cfg("todo", 0, 0)
        };
        assert_eq!(normalize_widget(tiny.clone()).w, MIN_WIDGET_W);
        assert_eq!(normalize_widget(tiny).h, MIN_WIDGET_H);
        let huge = WidgetConfig {
            w: 99_999,
            h: 99_999,
            ..cfg("todo", 0, 0)
        };
        assert_eq!(normalize_widget(huge.clone()).w, MAX_WIDGET_SIZE);
        assert_eq!(normalize_widget(huge).h, MAX_WIDGET_SIZE);
        // 合法尺寸原样保留
        assert_eq!(normalize_widget(cfg("cpuMem", 1, 2)), cfg("cpuMem", 1, 2));
    }

    #[test]
    fn legacy_layout_migrates_to_new_defaults() {
        let dir = unique_dir("legacy");
        let path = dir.join("widgets.json");
        // 旧配置无 w/h → 整体迁移到新默认布局；便签/待办保留
        let legacy = WidgetConfig {
            w: 0,
            h: 0,
            ..cfg("clock", 1200, 28)
        };
        save_store_at(
            &path,
            &WidgetStore {
                widgets: vec![legacy],
                notes: vec![note("n1", "a")],
                todos: vec![todo("t1", "x")],
                ..Default::default()
            },
        )
        .unwrap();
        let store = load_or_default(&path);
        assert_eq!(store.widgets, default_widgets());
        assert_eq!(store.notes, vec![note("n1", "a")]);
        assert_eq!(store.todos, vec![todo("t1", "x")]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn is_valid_kind_cases() {
        for k in VALID_KINDS {
            assert!(is_valid_kind(k));
        }
        assert!(is_valid_kind("weather"));
        assert!(!is_valid_kind("calendar"));
        assert!(!is_valid_kind("spectrum")); // 独立频谱组件已移除（音乐卡片内嵌）
        assert!(!is_valid_kind(""));
        assert!(!is_valid_kind("Clock")); // 大小写敏感
    }

    #[test]
    fn legacy_spectrum_and_duplicate_clock_are_cleaned() {
        let dir = unique_dir("cleanup");
        let path = dir.join("widgets.json");
        let mut clock2 = cfg("clock", 500, 200);
        clock2.id = "clock-2".into();
        let spectrum = cfg("spectrum", 10, 10);
        save_store_at(
            &path,
            &WidgetStore {
                widgets: vec![cfg("clock", 100, 100), clock2, spectrum, cfg("date", 900, 100)],
                notes: vec![],
                todos: vec![],
                ..Default::default()
            },
        )
        .unwrap();
        let store = load_or_default(&path);
        assert_eq!(
            store.widgets.iter().map(|w| w.id.as_str()).collect::<Vec<_>>(),
            vec!["clock", "date"]
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn upsert_clock_replaces_existing_clock() {
        let mut second = cfg("clock", 500, 200);
        second.id = "clock-2".into();
        let out = upsert_widget(&[cfg("clock", 100, 100), cfg("date", 900, 100)], &second);
        let clocks: Vec<_> = out.iter().filter(|w| w.kind == "clock").collect();
        assert_eq!(clocks.len(), 1);
        assert_eq!(clocks[0].id, "clock-2");
    }

    #[test]
    fn upsert_widget_insert_and_replace() {
        let list = vec![cfg("clock", 1200, 28)];
        // 新增
        let out = upsert_widget(&list, &cfg("date", 1200, 106));
        assert_eq!(out.len(), 2);
        // 同 id 替换位置
        let out = upsert_widget(&out, &cfg("clock", 100, 50));
        assert_eq!(out.len(), 2);
        assert!(out
            .iter()
            .any(|w| w.id == "clock" && w.x == 100 && w.y == 50));
    }

    #[test]
    fn normalize_style_keeps_valid_and_drops_invalid() {
        let valid = WidgetStyle {
            accent_color: Some("#12AbEf".into()),
            text_color: Some("#ffffff".into()),
            font_family: Some("  Microsoft YaHei UI  ".into()),
            material: Some("solid".into()),
            radius: Some(24),
            opacity: Some(80),
        };
        let n = normalize_style(valid);
        assert_eq!(n.accent_color.as_deref(), Some("#12AbEf"));
        assert_eq!(n.text_color.as_deref(), Some("#ffffff"));
        assert_eq!(n.font_family.as_deref(), Some("Microsoft YaHei UI"));
        assert_eq!(n.material.as_deref(), Some("solid"));
        assert_eq!(n.radius, Some(24));
        assert_eq!(n.opacity, Some(80));

        let invalid = WidgetStyle {
            accent_color: Some("red".into()),
            text_color: Some("#12345".into()),
            font_family: Some("   ".into()),
            material: Some("gold".into()),
            radius: Some(999),
            opacity: Some(999),
        };
        let n = normalize_style(invalid);
        assert_eq!(
            n,
            WidgetStyle {
                radius: Some(32),
                opacity: Some(100),
                ..WidgetStyle::default()
            }
        );
    }

    #[test]
    fn style_is_additive_for_legacy_widgets_json() {
        // 旧配置无 style 字段 → serde 补默认空对象，不会破坏反序列化
        let legacy: WidgetConfig = serde_json::from_str(
            r#"{"id":"clock","kind":"clock","x":1,"y":2,"w":200,"h":96,"collapsed":false,"locked":false}"#,
        )
        .expect("旧组件配置应可反序列化");
        assert_eq!(legacy.style, WidgetStyle::default());
        // 序列化时省略全部空字段，保持文件简洁
        let raw = serde_json::to_value(WidgetStyle::default()).unwrap();
        assert_eq!(raw, serde_json::json!({}));
    }

    #[test]
    fn normalize_widget_applies_style_normalization() {
        let mut c = cfg("music", 10, 20);
        c.style = WidgetStyle {
            accent_color: Some("#zzzzzz".into()),
            material: Some("none".into()),
            radius: Some(999),
            ..WidgetStyle::default()
        };
        let n = normalize_widget(c);
        assert_eq!(n.style.accent_color, None);
        assert_eq!(n.style.material.as_deref(), Some("none"));
        assert_eq!(n.style.radius, Some(32));
    }

    #[test]
    fn remove_widget_missing_id_noop() {
        let list = vec![cfg("clock", 1200, 28), cfg("date", 1200, 106)];
        assert_eq!(remove_widget(&list, "clock").len(), 1);
        assert_eq!(remove_widget(&list, "nope"), list); // 不存在 → 原样
    }

    #[test]
    fn upsert_note_insert_and_replace() {
        let list = vec![note("n1", "a")];
        let out = upsert_note(&list, &note("n2", "b"));
        assert_eq!(out.len(), 2);
        let moved = NoteItem {
            id: "n1".into(),
            x: 5,
            y: 6,
            w: 200,
            h: 150,
            text: "a".into(),
        };
        let out = upsert_note(&out, &moved);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0], moved);
    }

    #[test]
    fn remove_note_and_todo() {
        let notes = vec![note("n1", "a"), note("n2", "b")];
        assert_eq!(remove_note(&notes, "n2"), vec![note("n1", "a")]);
        let todos = vec![todo("t1", "x"), todo("t2", "y")];
        assert_eq!(remove_todo(&todos, "t1"), vec![todo("t2", "y")]);
    }

    #[test]
    fn upsert_todo_toggle_done() {
        let list = vec![todo("t1", "x")];
        let done = TodoItem {
            id: "t1".into(),
            text: "x".into(),
            done: true,
        };
        let out = upsert_todo(&list, &done);
        assert_eq!(out.len(), 1);
        assert!(out[0].done);
    }

    #[test]
    fn save_load_roundtrip() {
        let dir = unique_dir("roundtrip");
        let path = dir.join("widgets.json");
        let store = WidgetStore {
            widgets: vec![cfg("clock", 1, 2)],
            notes: vec![note("n1", "hi")],
            todos: vec![todo("t1", "buy milk")],
            ..Default::default()
        };
        save_store_at(&path, &store).unwrap();
        assert_eq!(load_store_at(&path), Some(store));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn load_missing_or_corrupt() {
        let dir = unique_dir("corrupt");
        // 缺失 → None；load_or_default 回退默认五组件
        let path = dir.join("widgets.json");
        assert!(load_store_at(&path).is_none());
        assert_eq!(load_or_default(&path).widgets, default_widgets());
        // 损坏 → None（.bak 也缺失）
        std::fs::write(&path, b"{ not json").unwrap();
        assert!(load_store_at(&path).is_none());
        // 损坏但有 .bak → 回退 .bak
        let bak = dir.join("widgets.json.bak");
        save_store_at(
            &bak,
            &WidgetStore {
                widgets: vec![cfg("date", 9, 9)],
                ..Default::default()
            },
        )
        .unwrap();
        let store = load_store_at(&path).unwrap();
        assert_eq!(store.widgets, vec![cfg("date", 9, 9)]);
        std::fs::remove_dir_all(&dir).ok();
    }
}
