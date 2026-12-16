//! 容器命令：桌面项只读列表、虚拟移动（不改文件）、布局持久化、打开/定位、虚拟分组。

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use windows::core::{w, Interface, PCWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC, SelectObject,
    BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED, STGM_READ,
};
use windows::Win32::UI::Controls::IImageList;
use windows::Win32::UI::Shell::{
    FOLDERID_Desktop, IShellLinkW, SHGetFileInfoW, SHGetImageList, SHGetKnownFolderPath, ShellLink,
    GIL_FORSHELL, KF_FLAG_DEFAULT, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGFI_SYSICONINDEX,
    SHIL_JUMBO,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DestroyIcon, DrawIconEx, FindWindowExW, ShowWindow, DI_NORMAL, HICON, SW_HIDE, SW_SHOW,
};

use crate::persistence::{
    atomic_write, default_display_id, guard_write, load_with_fallback, with_config_write,
    CURRENT_SCHEMA_VERSION,
};

/// 分组/接管状态变更广播（控制台 → 桌面浮层）
pub const GROUPS_CHANGED: &str = "lumina://groups-changed";
pub const DESKTOP_ICONS_CHANGED: &str = "lumina://desktop-icons-changed";

/// 内置「桌面」分组 id：展示所有未归组项，不可删除
pub const DESKTOP_GROUP_ID: &str = "desktop";

/// 分组盒子尺寸约束
pub const MIN_GROUP_W: i32 = 220;
pub const MIN_GROUP_H: i32 = 160;
pub const MAX_GROUP_SIZE: i32 = 3000;

/// 容器布局条目（屏内逻辑像素；虚拟移动不改动文件本身）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayoutEntry {
    pub path: String,
    pub x: i32,
    pub y: i32,
    /// 所属显示器（v2 新增；旧数据迁移为 primary）
    #[serde(default = "crate::persistence::default_display_id")]
    pub display_id: String,
}

/// 虚拟分组（含盒子几何；旧数据无几何字段 → serde 补 0，加载时回填默认）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GroupEntry {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub x: i32,
    #[serde(default)]
    pub y: i32,
    #[serde(default)]
    pub w: i32,
    #[serde(default)]
    pub h: i32,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub item_paths: Vec<String>,
    /// 所属显示器（v2 新增；旧数据迁移为 primary）
    #[serde(default = "crate::persistence::default_display_id")]
    pub display_id: String,
}

/// 容器持久化数据（containers.json）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContainerStore {
    /// 配置版本；旧文件缺省按 1 处理
    #[serde(default = "crate::persistence::default_schema_version")]
    pub schema_version: u32,
    pub layout: Vec<LayoutEntry>,
    pub groups: Vec<GroupEntry>,
    /// 是否隐藏了系统桌面图标（接管桌面）
    #[serde(default)]
    pub desktop_icons_hidden: bool,
}

impl Default for ContainerStore {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            layout: Vec::new(),
            groups: Vec::new(),
            desktop_icons_hidden: false,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct ContainerItem {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: u64,
}

// ---- 内部工具 ----

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("containers.json"))
        .map_err(|e| e.to_string())
}

/// 纯函数：从指定路径读取 store（损坏回退 .bak，均失败返回默认值）——可单测
pub(crate) fn load_store_at(path: &std::path::Path) -> ContainerStore {
    let mut store: ContainerStore = load_with_fallback(path).unwrap_or_default();
    if store.schema_version == 0 {
        store.schema_version = 1;
    }
    for e in &mut store.layout {
        if e.display_id.trim().is_empty() {
            e.display_id = default_display_id();
        }
    }
    for g in &mut store.groups {
        if g.display_id.trim().is_empty() {
            g.display_id = default_display_id();
        }
    }
    store
}

/// 纯函数：原子写入指定路径——可单测（写入前统一 schema 版本）
pub(crate) fn save_store_at(path: &std::path::Path, store: &ContainerStore) -> Result<(), String> {
    let mut next = store.clone();
    next.schema_version = CURRENT_SCHEMA_VERSION;
    atomic_write(path, &next).map_err(|e| e.to_string())
}

fn load_store(app: &AppHandle) -> ContainerStore {
    store_path(app)
        .ok()
        .map(|p| load_store_at(&p))
        .unwrap_or_default()
}

fn save_store(app: &AppHandle, store: &ContainerStore) -> Result<(), String> {
    guard_write()?;
    let p = store_path(app)?;
    save_store_at(&p, store)
}

pub(crate) fn desktop_dir_path() -> Result<PathBuf, String> {
    desktop_dir()
}

fn desktop_dir() -> Result<PathBuf, String> {
    unsafe {
        let path = SHGetKnownFolderPath(&FOLDERID_Desktop, KF_FLAG_DEFAULT, None)
            .map_err(|e| format!("SHGetKnownFolderPath: {e}"))?;
        let s = path
            .to_string()
            .map_err(|e| format!("path to_string: {e}"))?;
        Ok(PathBuf::from(s))
    }
}

/// 跳过 .ini（desktop.ini）与 .lnk 目标解析（v1 直接展示）
fn list_desktop() -> Result<Vec<ContainerItem>, String> {
    let dir = desktop_dir()?;
    let mut items = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == "desktop.ini" {
            continue;
        }
        let md = entry.metadata().map_err(|e| e.to_string())?;
        items.push(ContainerItem {
            name,
            path: entry.path().to_string_lossy().into_owned(),
            is_dir: md.is_dir(),
            size: md.len(),
            modified: md
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0),
        });
    }
    items.sort_by_key(|a| a.name.to_lowercase());
    Ok(items)
}

// ---- 命令 ----

#[tauri::command]
pub fn container_list_items() -> Result<Vec<ContainerItem>, String> {
    list_desktop()
}

/// 通用目录列表：返回指定路径下的文件/文件夹（用于 Dock 文件夹堆叠预览）
#[tauri::command]
pub fn list_directory(path: String) -> Result<Vec<ContainerItem>, String> {
    let dir = PathBuf::from(&path);
    if !dir.is_dir() {
        return Err(format!("not a directory: {path}"));
    }
    let mut items = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| format!("read_dir failed: {e}"))? {
        let entry = entry.map_err(|e| format!("entry: {e}"))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        // 跳过系统垃圾文件
        if name == "desktop.ini" || name.starts_with(".") {
            continue;
        }
        let md = entry.metadata().map_err(|e| format!("metadata: {e}"))?;
        items.push(ContainerItem {
            name,
            path: entry.path().to_string_lossy().into_owned(),
            is_dir: md.is_dir(),
            size: md.len(),
            modified: md
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0),
        });
    }
    // 文件夹优先，然后按名称排序
    items.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(items)
}

/// 取路径所在磁盘根（如 `E:\`、`\\server\share\`）；相对路径返回 None
fn path_root(path: &Path) -> Option<&Path> {
    let first = path.components().next()?;
    if !matches!(first, Component::Prefix(_) | Component::RootDir) {
        return None;
    }
    let root = path.ancestors().last()?;
    if root.as_os_str().is_empty() {
        None
    } else {
        Some(root)
    }
}

/// 存在性判定（可注入 exists，便于单测）：
/// 路径缺失但所在磁盘根也不存在时（可移动磁盘未挂载），按存在处理，
/// 避免 Dock 幽灵项自愈误删离线磁盘上的固定项。
fn exists_or_offline_with(path: &Path, exists: impl Fn(&Path) -> bool) -> bool {
    if exists(path) {
        return true;
    }
    path_root(path).map(|root| !exists(root)).unwrap_or(false)
}

/// 批量校验路径是否存在（Dock 幽灵项自愈）。
/// 应用被卸载/快捷方式被移动后，Dock 固定项可能指向不存在的路径；
/// 前端启动与列表变化时调用本命令，剔除失效项。
/// 离线磁盘（盘符根不存在）视为仍存在，防止误删可移动设备上的固定项。
#[tauri::command]
pub fn fs_exists(paths: Vec<String>) -> Vec<bool> {
    paths
        .iter()
        .map(|p| exists_or_offline_with(Path::new(p), |x| x.exists()))
        .collect()
}

/// 文件/文件夹重命名：old_path 为完整路径，new_name 为新文件名（不含路径）
#[tauri::command]
pub fn fs_rename(old_path: String, new_name: String) -> Result<String, String> {
    let old = PathBuf::from(&old_path);
    if !old.exists() {
        return Err(format!("path not found: {old_path}"));
    }
    if new_name.trim().is_empty() || new_name.contains(['/', '\\', ':']) {
        return Err(format!("invalid name: {new_name}"));
    }
    let parent = old.parent().ok_or("cannot rename root entry")?;
    let new_path = parent.join(&new_name);
    if new_path.exists() {
        return Err(format!("name already exists: {new_name}"));
    }
    fs::rename(&old, &new_path).map_err(|e| format!("rename failed: {e}"))?;
    Ok(new_path.to_string_lossy().into_owned())
}

/// 递归复制（跨盘移动的回退路径）
fn copy_recursive(src: &std::path::Path, dst: &std::path::Path) -> std::io::Result<()> {
    if src.is_dir() {
        fs::create_dir_all(dst)?;
        for entry in fs::read_dir(src)? {
            let entry = entry?;
            copy_recursive(&entry.path(), &dst.join(entry.file_name()))?;
        }
    } else {
        fs::copy(src, dst)?;
    }
    Ok(())
}

/// 移动文件/文件夹到目标目录：同盘直接 rename，跨盘退化为递归复制后删除源
#[tauri::command]
pub fn fs_move(src: String, dst_dir: String) -> Result<String, String> {
    let src_path = PathBuf::from(&src);
    let dir = PathBuf::from(&dst_dir);
    if !src_path.exists() {
        return Err(format!("源路径不存在：{src}"));
    }
    if !dir.is_dir() {
        return Err(format!("目标不是文件夹：{dst_dir}"));
    }
    let name = src_path.file_name().ok_or("无效的源路径")?.to_os_string();

    let src_canon = src_path
        .canonicalize()
        .map_err(|e| format!("解析源路径失败：{e}"))?;
    let dir_canon = dir
        .canonicalize()
        .map_err(|e| format!("解析目标路径失败：{e}"))?;
    // 禁止把文件夹移进它自身或它的子目录
    if src_canon.is_dir() && dir_canon.starts_with(&src_canon) {
        return Err("不能把文件夹移动到它自身或其子目录中".into());
    }
    let target = dir_canon.join(&name);
    // 对外返回原始形态路径（不带 canonicalize 的 \\?\ 前缀）
    let out_path = dir.join(&name);
    if target == src_canon {
        // 已在目标目录内，无操作
        return Ok(out_path.to_string_lossy().into_owned());
    }
    if target.exists() {
        return Err(format!("目标位置已存在同名项：{}", name.to_string_lossy()));
    }

    let is_dir = src_canon.is_dir();
    if fs::rename(&src_canon, &target).is_err() {
        // 跨盘等 rename 不可用的场景：复制成功后删除源
        if let Err(e) = copy_recursive(&src_canon, &target) {
            let _ = if is_dir {
                fs::remove_dir_all(&target)
            } else {
                fs::remove_file(&target)
            };
            return Err(format!("移动失败（复制阶段）：{e}"));
        }
        let removed = if is_dir {
            fs::remove_dir_all(&src_canon)
        } else {
            fs::remove_file(&src_canon)
        };
        if let Err(e) = removed {
            return Err(format!("已复制到目标位置，但删除源失败：{e}"));
        }
    }
    Ok(out_path.to_string_lossy().into_owned())
}

/// 删除文件或非空文件夹（永久删除，不走回收站）
#[tauri::command]
pub fn fs_delete(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("path not found: {path}"));
    }
    let md = fs::metadata(&p).map_err(|e| format!("metadata: {e}"))?;
    if md.is_dir() {
        fs::remove_dir_all(&p).map_err(|e| format!("remove_dir_all failed: {e}"))?;
    } else {
        fs::remove_file(&p).map_err(|e| format!("remove_file failed: {e}"))?;
    }
    Ok(())
}

/// 虚拟移动：只更新布局存储，不触碰用户文件
#[tauri::command]
pub fn container_move_item(app: AppHandle, path: String, x: i32, y: i32) -> Result<(), String> {
    with_config_write(|| {
        let mut store = load_store(&app);
        if let Some(entry) = store.layout.iter_mut().find(|e| e.path == path) {
            entry.x = x;
            entry.y = y;
        } else {
            store.layout.push(LayoutEntry {
                path,
                x,
                y,
                display_id: default_display_id(),
            });
        }
        save_store(&app, &store)
    })
}

/// 批量保存布局（拖拽结束后一次落盘，减少 IO）
#[tauri::command]
pub fn container_save_layout(app: AppHandle, entries: Vec<LayoutEntry>) -> Result<(), String> {
    with_config_write(|| {
        let mut store = load_store(&app);
        for mut e in entries {
            if e.display_id.trim().is_empty() {
                e.display_id = default_display_id();
            }
            if let Some(existing) = store.layout.iter_mut().find(|x| x.path == e.path) {
                existing.x = e.x;
                existing.y = e.y;
                existing.display_id = e.display_id;
            } else {
                store.layout.push(e);
            }
        }
        save_store(&app, &store)
    })
}

#[tauri::command]
pub fn container_load_layout(app: AppHandle) -> Vec<LayoutEntry> {
    load_store(&app).layout
}

/// 打开项目（opener 插件：文件用默认程序、目录用资源管理器）
#[tauri::command]
pub fn container_open_item(app: AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

/// 在资源管理器中定位
#[tauri::command]
pub fn container_reveal_item(app: AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .reveal_item_in_dir(path)
        .map_err(|e| e.to_string())
}

// ---- 分组几何 / 默认组（纯函数，可单测） ----

/// 内置「桌面」组：左侧默认位置，展示所有未归组项
fn default_desktop_group() -> GroupEntry {
    GroupEntry {
        id: DESKTOP_GROUP_ID.into(),
        name: "桌面".into(),
        x: 48,
        y: 72,
        w: 380,
        h: 460,
        locked: false,
        item_paths: Vec::new(),
        display_id: default_display_id(),
    }
}

/// 旧分组无几何（w/h=0）→ 回填默认尺寸；坐标不为负；尺寸钳位
pub(crate) fn normalize_group(mut g: GroupEntry) -> GroupEntry {
    if g.w <= 0 {
        g.w = 320;
    }
    if g.h <= 0 {
        g.h = 380;
    }
    g.w = g.w.clamp(MIN_GROUP_W, MAX_GROUP_SIZE);
    g.h = g.h.clamp(MIN_GROUP_H, MAX_GROUP_SIZE);
    g.x = g.x.max(0);
    g.y = g.y.max(0);
    if g.display_id.trim().is_empty() {
        g.display_id = default_display_id();
    }
    g
}

/// 保证内置「桌面」组存在（返回是否有改动）
pub(crate) fn ensure_desktop_group(store: &mut ContainerStore) -> bool {
    if store.groups.iter().any(|g| g.id == DESKTOP_GROUP_ID) {
        return false;
    }
    store.groups.insert(0, default_desktop_group());
    true
}

/// 收纳箱之间 / 与视口边缘的最小间距（与前端 GROUP_GAP 对齐）
const GROUP_GAP: i32 = 8;

/// 新建分组默认尺寸（与前端 IconBox 默认值对齐）
const NEW_GROUP_W: i32 = 320;
const NEW_GROUP_H: i32 = 380;

fn group_fits(groups: &[GroupEntry], x: i32, y: i32, vw: i32, vh: i32) -> bool {
    if x < GROUP_GAP
        || y < GROUP_GAP
        || x + NEW_GROUP_W + GROUP_GAP > vw
        || y + NEW_GROUP_H + GROUP_GAP > vh
    {
        return false;
    }
    groups.iter().all(|g| {
        x + NEW_GROUP_W + GROUP_GAP <= g.x
            || g.x + g.w + GROUP_GAP <= x
            || y + NEW_GROUP_H + GROUP_GAP <= g.y
            || g.y + g.h + GROUP_GAP <= y
    })
}

/// 新建分组坐标：优先沿用级联坐标，被占用时按 16px 网格扫描最近空位，避免与已有分组重叠。
pub(crate) fn next_group_geometry(groups: &[GroupEntry], viewport: (i32, i32)) -> (i32, i32) {
    let (vw, vh) = viewport;
    if groups.is_empty() {
        return (48, 72);
    }
    let max_x = (vw - NEW_GROUP_W - GROUP_GAP).max(GROUP_GAP);
    let max_y = (vh - NEW_GROUP_H - GROUP_GAP).max(GROUP_GAP);
    // 从左上角开始找最近空位：紧凑贴边排列，避免错位摆放后把整列空间堵死
    let pref_x = GROUP_GAP.min(max_x);
    let pref_y = GROUP_GAP.min(max_y);
    if group_fits(groups, pref_x, pref_y, vw, vh) {
        return (pref_x, pref_y);
    }
    let mut best: Option<(i64, i32, i32)> = None;
    let mut y = GROUP_GAP;
    while y <= max_y {
        let mut x = GROUP_GAP;
        while x <= max_x {
            if group_fits(groups, x, y, vw, vh) {
                let dx = (x - pref_x) as i64;
                let dy = (y - pref_y) as i64;
                let dist = dx * dx + dy * dy;
                if best.map_or(true, |(bd, _, _)| dist < bd) {
                    best = Some((dist, x, y));
                }
            }
            x += 16;
        }
        y += 16;
    }
    best.map_or((pref_x, pref_y), |(_, x, y)| (x, y))
}

/// 按 id 覆盖或追加
pub(crate) fn upsert_group(list: &[GroupEntry], g: GroupEntry) -> Vec<GroupEntry> {
    let mut out = list.to_vec();
    match out.iter_mut().find(|x| x.id == g.id) {
        Some(slot) => *slot = g,
        None => out.push(g),
    }
    out
}

/// 读取分组并补齐默认组（缺失/旧数据归一化后落盘）
fn groups_normalized(app: &AppHandle) -> Result<Vec<GroupEntry>, String> {
    let read_only = crate::persistence::is_read_only();
    let work = || -> Result<Vec<GroupEntry>, String> {
        let mut store = load_store(app);
        let added = ensure_desktop_group(&mut store);
        let normalized: Vec<GroupEntry> =
            store.groups.iter().cloned().map(normalize_group).collect();
        if (added || normalized != store.groups) && !read_only {
            store.groups = normalized.clone();
            save_store(app, &store)?;
        }
        Ok(normalized)
    };
    if read_only {
        work()
    } else {
        with_config_write(work)
    }
}

// ---- 分组命令 ----

#[tauri::command]
pub fn group_list(app: AppHandle) -> Vec<GroupEntry> {
    groups_normalized(&app).unwrap_or_default()
}

#[tauri::command]
pub fn group_create(app: AppHandle, name: String) -> Result<Vec<GroupEntry>, String> {
    with_config_write(|| {
        let mut store = load_store(&app);
        ensure_desktop_group(&mut store);
        let viewport = crate::display::primary_display()
            .map(|d| {
                let (_, _, w, h) = d.logical_work_area();
                (w.round() as i32, h.round() as i32)
            })
            .filter(|(w, h)| *w >= NEW_GROUP_W && *h >= NEW_GROUP_H)
            .unwrap_or((1536, 816));
        let (x, y) = next_group_geometry(&store.groups, viewport);
        let id = format!(
            "g{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        );
        store.groups.push(GroupEntry {
            id,
            name: if name.trim().is_empty() {
                "新分组".into()
            } else {
                name
            },
            x,
            y,
            w: 320,
            h: 380,
            locked: false,
            item_paths: Vec::new(),
            display_id: default_display_id(),
        });
        save_store(&app, &store)?;
        let groups = store.groups;
        let _ = app.emit(GROUPS_CHANGED, groups.clone());
        Ok(groups)
    })
}

/// 整组保存（拖动/缩放/锁定/重命名都走这里）
#[tauri::command]
pub fn group_update(app: AppHandle, group: GroupEntry) -> Result<Vec<GroupEntry>, String> {
    if group.id.trim().is_empty() {
        return Err("group id is empty".into());
    }
    with_config_write(|| {
        let mut store = load_store(&app);
        ensure_desktop_group(&mut store);
        let g = normalize_group(GroupEntry {
            name: if group.name.trim().is_empty() {
                "未命名".into()
            } else {
                group.name
            },
            ..group
        });
        store.groups = upsert_group(&store.groups, g);
        save_store(&app, &store)?;
        let groups = store.groups;
        let _ = app.emit(GROUPS_CHANGED, groups.clone());
        Ok(groups)
    })
}

#[tauri::command]
pub fn group_remove(app: AppHandle, id: String) -> Result<Vec<GroupEntry>, String> {
    if id == DESKTOP_GROUP_ID {
        return Err("默认桌面分组不可删除".into());
    }
    with_config_write(|| {
        let mut store = load_store(&app);
        ensure_desktop_group(&mut store);
        store.groups.retain(|g| g.id != id);
        save_store(&app, &store)?;
        let groups = store.groups;
        let _ = app.emit(GROUPS_CHANGED, groups.clone());
        Ok(groups)
    })
}

#[tauri::command]
pub fn group_add_item(
    app: AppHandle,
    group_id: String,
    path: String,
) -> Result<Vec<GroupEntry>, String> {
    with_config_write(|| {
        let mut store = load_store(&app);
        let g = store
            .groups
            .iter_mut()
            .find(|g| g.id == group_id)
            .ok_or("group not found")?;
        if !g.item_paths.contains(&path) {
            g.item_paths.push(path);
        }
        save_store(&app, &store)?;
        let groups = store.groups;
        let _ = app.emit(GROUPS_CHANGED, groups.clone());
        Ok(groups)
    })
}

#[tauri::command]
pub fn group_remove_item(
    app: AppHandle,
    group_id: String,
    path: String,
) -> Result<Vec<GroupEntry>, String> {
    with_config_write(|| {
        let mut store = load_store(&app);
        let g = store
            .groups
            .iter_mut()
            .find(|g| g.id == group_id)
            .ok_or("group not found")?;
        g.item_paths.retain(|p| *p != path);
        save_store(&app, &store)?;
        let groups = store.groups;
        let _ = app.emit(GROUPS_CHANGED, groups.clone());
        Ok(groups)
    })
}

// ---- 接管桌面图标（隐藏/恢复系统 SysListView32） ----

/// 找桌面的图标列表窗口（Progman 下或某个 WorkerW 下）
fn find_desktop_listview() -> Option<HWND> {
    unsafe {
        if let Ok(progman) =
            windows::Win32::UI::WindowsAndMessaging::FindWindowW(w!("Progman"), PCWSTR::null())
        {
            if let Ok(dv) = FindWindowExW(Some(progman), None, w!("SHELLDLL_DefView"), None) {
                if let Ok(lv) = FindWindowExW(Some(dv), None, w!("SysListView32"), None) {
                    return Some(lv);
                }
            }
        }
        // 遍历同级 WorkerW（Win10/11 常见：SHELLDLL_DefView 挂在某个 WorkerW 下）
        let mut prev: Option<HWND> = None;
        loop {
            let ww = match FindWindowExW(None, prev, w!("WorkerW"), None) {
                Ok(h) => h,
                Err(_) => break,
            };
            if let Ok(dv) = FindWindowExW(Some(ww), None, w!("SHELLDLL_DefView"), None) {
                if let Ok(lv) = FindWindowExW(Some(dv), None, w!("SysListView32"), None) {
                    return Some(lv);
                }
            }
            prev = Some(ww);
        }
        None
    }
}

/// 显示/隐藏系统桌面图标（幂等；仅作用于列表窗口，不改注册表设置）
fn set_desktop_icons_visible(visible: bool) -> Result<(), String> {
    let lv = find_desktop_listview().ok_or("未找到桌面图标窗口（explorer 未运行？）")?;
    unsafe {
        let _ = ShowWindow(lv, if visible { SW_SHOW } else { SW_HIDE });
    }
    Ok(())
}

#[tauri::command]
pub fn desktop_icons_get(app: AppHandle) -> bool {
    load_store(&app).desktop_icons_hidden
}

#[tauri::command]
pub fn desktop_icons_set(app: AppHandle, hidden: bool) -> Result<bool, String> {
    with_config_write(|| {
        set_desktop_icons_visible(!hidden)?;
        let mut store = load_store(&app);
        store.desktop_icons_hidden = hidden;
        if let Err(e) = save_store(&app, &store) {
            // 持久化失败时回滚系统图标可见性，避免状态不一致
            let _ = set_desktop_icons_visible(hidden);
            return Err(e);
        }
        let _ = app.emit(DESKTOP_ICONS_CHANGED, hidden);
        Ok(hidden)
    })
}

/// 启动时按持久化状态应用（app 启动 → 接管；关闭接管 → 无需处理）
pub fn apply_saved_desktop_icons(app: &AppHandle) {
    if load_store(app).desktop_icons_hidden {
        if let Err(e) = set_desktop_icons_visible(false) {
            log::warn!("apply desktop icons hidden failed: {e}");
        }
    }
}

/// 退出前恢复系统桌面图标（避免程序退出后桌面空无一物）
pub fn restore_desktop_icons() {
    if let Err(e) = set_desktop_icons_visible(true) {
        log::warn!("restore desktop icons failed: {e}");
    }
}

/// 上次异常退出后的启动修复：仅当未开启接管时恢复系统图标。
/// 接管开启时 `apply_saved_desktop_icons` 会立刻重新隐藏，先显示只会造成启动闪烁。
pub fn heal_desktop_icons_on_startup(app: &AppHandle) {
    if !load_store(app).desktop_icons_hidden {
        restore_desktop_icons();
    }
}

// ---- 图标提取（shell 高清图标 → PNG base64） ----

/// 输出 PNG 边长：图标在 UI 中以 32~34 CSS px 显示，125%~200% 缩放下
/// 最多约 68 物理像素，128 留足余量（高分屏不发虚）
const ICON_OUT: usize = 128;

/// 是否快捷方式（.lnk）：直接取 .lnk 自身图标会带快捷方式箭头角标
fn is_shortcut(path: &str) -> bool {
    path.len() >= 4 && path.as_bytes()[path.len() - 4..].eq_ignore_ascii_case(b".lnk")
}

/// 解析 .lnk 的真实目标路径（失败返回 None）。
/// COM 需在调用线程初始化：Tauri command 跑在运行时工作线程，未必已初始化，
/// 这里按需 CoInitializeEx；S_FALSE 同样需要配对 CoUninitialize。
/// RPC_E_CHANGED_MODE（线程已以其它模式初始化）视为可用但不配对反初始化。
fn resolve_shortcut_target(path: &str) -> Option<String> {
    unsafe {
        let inited = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let out = (|| -> Option<String> {
            let link: IShellLinkW = CoCreateInstance(
                &ShellLink,
                None::<&windows::core::IUnknown>,
                CLSCTX_INPROC_SERVER,
            )
            .ok()?;
            let pf: IPersistFile = link.cast().ok()?;
            let wide: Vec<u16> = path.encode_utf16().chain([0]).collect();
            pf.Load(PCWSTR(wide.as_ptr()), STGM_READ).ok()?;
            let mut buf = [0u16; 512];
            link.GetPath(&mut buf, std::ptr::null_mut(), 0).ok()?;
            let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            (len > 0).then(|| String::from_utf16_lossy(&buf[..len]))
        })();
        if inited {
            CoUninitialize();
        }
        out
    }
}

/// 取高清图标句柄：优先 256px 系统图像列表（JUMBO），
/// 失败回退 32px 大图标。返回的 HICON 由调用方 DestroyIcon。
fn load_icon(wide: &[u16]) -> Option<HICON> {
    unsafe {
        if let Ok(list) = SHGetImageList::<IImageList>(SHIL_JUMBO as i32) {
            let mut info = SHFILEINFOW::default();
            let r = SHGetFileInfoW(
                PCWSTR(wide.as_ptr()),
                windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES(0),
                Some(&mut info),
                std::mem::size_of::<SHFILEINFOW>() as u32,
                SHGFI_SYSICONINDEX,
            );
            if r != 0 {
                if let Ok(hicon) = list.GetIcon(info.iIcon, GIL_FORSHELL) {
                    if !hicon.0.is_null() {
                        return Some(hicon);
                    }
                }
            }
        }
        let mut info = SHFILEINFOW::default();
        let r = SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES(0),
            Some(&mut info),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        );
        if r == 0 || info.hIcon.0.is_null() {
            None
        } else {
            Some(HICON(info.hIcon.0))
        }
    }
}

/// HICON → PNG 字节（32bpp DIB，BGRA bottom-up → RGBA top-down）
fn render_icon_png(hicon: HICON) -> Result<Vec<u8>, String> {
    let s = ICON_OUT;
    unsafe {
        let header = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: s as i32,
            biHeight: s as i32, // bottom-up（GDI 绘制不支持 top-down DIB——实测画不上去）
            biPlanes: 1,
            biBitCount: 32,
            biCompression: 0, // BI_RGB
            ..Default::default()
        };
        let bmi = BITMAPINFO {
            bmiHeader: header,
            bmiColors: [Default::default(); 1],
        };
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let hdc = GetDC(None);
        let memdc = CreateCompatibleDC(Some(hdc));
        let hbm = CreateDIBSection(Some(memdc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0)
            .map_err(|e| format!("CreateDIBSection: {e}"))?;
        // 清底（DIB 初始内容未定义，防垃圾背景）
        std::ptr::write_bytes(bits as *mut u8, 0, s * s * 4);
        let old = SelectObject(memdc, hbm.into());
        // 清底 + 绘制图标
        let _ = DrawIconEx(memdc, 0, 0, hicon, s as i32, s as i32, 0, None, DI_NORMAL);
        // 注意：DIB section 是直写缓冲，DrawIconEx 后 bits 已含内容；
        // 不要调用 GetDIBits 读回（实测会清零 DIB 自身缓冲——未定义行为）
        // BGRA(bottom-up) → RGBA(top-down)：按行从底到顶翻转
        let raw = std::slice::from_raw_parts(bits as *const u8, s * s * 4);
        let mut rgba = Vec::with_capacity(s * s * 4);
        for row in (0..s).rev() {
            let start = row * s * 4;
            for px in raw[start..start + s * 4].as_chunks::<4>().0 {
                rgba.extend_from_slice(&[px[2], px[1], px[0], px[3]]);
            }
        }
        SelectObject(memdc, old);
        let _ = DeleteObject(hbm.into());
        let _ = DeleteDC(memdc);
        let _ = ReleaseDC(None, hdc);

        let img = image::RgbaImage::from_raw(s as u32, s as u32, rgba)
            .ok_or_else(|| "RgbaImage::from_raw failed".to_string())?;
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        Ok(out.into_inner())
    }
}

// ---- 图标缓存：进程内 LRU + 磁盘（按路径+修改时间+大小失效） ----

/// 进程内缓存上限（条）：128px PNG base64 约 6~20KB，256 条约几 MB
const ICON_MEM_LIMIT: usize = 256;

type IconMemCache = Mutex<(HashMap<String, String>, VecDeque<String>)>;

fn icon_mem_cache() -> &'static IconMemCache {
    static CACHE: OnceLock<IconMemCache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new((HashMap::new(), VecDeque::new())))
}

fn mem_get(key: &str) -> Option<String> {
    let Ok(mut guard) = icon_mem_cache().lock() else {
        return None;
    };
    let hit = guard.0.get(key).cloned();
    if hit.is_some() {
        // 命中提到队尾（真正的 LRU：淘汰最久未用的）
        if let Some(pos) = guard.1.iter().position(|k| k == key) {
            guard.1.remove(pos);
        }
        guard.1.push_back(key.to_string());
    }
    hit
}

fn mem_put(key: String, value: String) {
    let Ok(mut guard) = icon_mem_cache().lock() else {
        return;
    };
    if guard.0.insert(key.clone(), value).is_none() {
        guard.1.push_back(key);
        while guard.1.len() > ICON_MEM_LIMIT {
            if let Some(old) = guard.1.pop_front() {
                guard.0.remove(&old);
            }
        }
    }
}

fn fnv1a64(bytes: &[u8], seed: u64) -> u64 {
    let mut h = seed;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// 纯函数：图标缓存键（路径 + 修改时间纳秒 + 文件大小，任一变化即失效），
/// 输出 32 位十六进制串直接用作 PNG 文件名
pub(crate) fn icon_cache_key(path: &str, modified_nanos: u128, size: u64) -> String {
    let a = fnv1a64(path.as_bytes(), 0xcbf29ce484222325);
    let stamp = format!("{modified_nanos}:{size}");
    let b = fnv1a64(stamp.as_bytes(), 0x9e3779b97f4a7c15);
    format!("{a:016x}{b:016x}")
}

/// 文件修改时间（纳秒）与大小；路径不存在/取不到时返回 (0, 0)
fn file_stamp(path: &str) -> (u128, u64) {
    fs::metadata(path)
        .ok()
        .map(|m| {
            let modified = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            (modified, m.len())
        })
        .unwrap_or((0, 0))
}

/// 图标磁盘缓存目录（app_data/icon-cache），失败返回 None（不阻塞图标提取）
fn icon_cache_dir(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?.join("icon-cache");
    fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

#[tauri::command]
pub fn container_icon(app: AppHandle, path: String) -> Result<String, String> {
    let r = icon_cached_base64(&app, &path);
    match &r {
        Ok(b64) => log::debug!("icon ok: {path} len={}", b64.len()),
        Err(e) => log::warn!("icon fail: {path}: {e}"),
    }
    r
}

/// 带缓存的图标获取：内存 → 磁盘 → shell 提取后回填两级缓存。
/// 桌面刷新、多个渲染入口重复请求同一路径时不再重复跑 shell/COM 提取。
fn icon_cached_base64(app: &AppHandle, path: &str) -> Result<String, String> {
    let (modified, size) = file_stamp(path);
    let key = icon_cache_key(path, modified, size);
    if let Some(hit) = mem_get(&key) {
        return Ok(hit);
    }
    let cache_file = icon_cache_dir(app).map(|d| d.join(format!("{key}.png")));
    if let Some(file) = &cache_file {
        if let Ok(bytes) = fs::read(file) {
            if bytes.len() > 32 {
                let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                mem_put(key, b64.clone());
                log::debug!("icon cache hit(disk): {path}");
                return Ok(b64);
            }
        }
    }
    let png = icon_png_bytes(path)?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
    mem_put(key, b64.clone());
    if let Some(file) = cache_file {
        // 缓存写入失败不影响本次返回（下次再提取即可）
        if let Err(e) = fs::write(&file, &png) {
            log::debug!("icon cache write failed: {e}");
        }
    }
    Ok(b64)
}

fn icon_png_bytes(path: &str) -> Result<Vec<u8>, String> {
    // 快捷方式解析真实目标后取图标：既去掉箭头角标，也能拿到目标的 256px 大图
    let source = if is_shortcut(path) {
        match resolve_shortcut_target(path) {
            Some(t) if !t.is_empty() => {
                log::debug!("icon: shortcut {path} -> {t}");
                t
            }
            _ => path.to_string(),
        }
    } else {
        path.to_string()
    };
    let wide: Vec<u16> = source.encode_utf16().chain([0]).collect();
    let hicon = load_icon(&wide).ok_or_else(|| {
        log::warn!("icon: load_icon failed for {source}");
        "icon not found".to_string()
    })?;
    let out = render_icon_png(hicon);
    unsafe {
        let _ = DestroyIcon(hicon);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static SEQ: AtomicU32 = AtomicU32::new(0);

    fn temp_store_path(name: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        std::env::temp_dir().join(format!("lumina-store-{name}-{n}.json"))
    }

    fn entry(path: &str, x: i32, y: i32) -> LayoutEntry {
        LayoutEntry {
            path: path.into(),
            x,
            y,
            display_id: default_display_id(),
        }
    }

    fn group(id: &str, name: &str) -> GroupEntry {
        GroupEntry {
            id: id.into(),
            name: name.into(),
            x: 0,
            y: 0,
            w: 0,
            h: 0,
            locked: false,
            item_paths: Vec::new(),
            display_id: default_display_id(),
        }
    }

    #[test]
    fn shortcut_extension_detection() {
        assert!(is_shortcut("C:\\Users\\a\\Desktop\\微信.lnk"));
        assert!(is_shortcut("C:\\x.LNK"));
        assert!(!is_shortcut("C:\\x.txt"));
        assert!(!is_shortcut("C:\\x.lnk.bak"));
        assert!(!is_shortcut("lnk"));
    }

    #[test]
    fn icon_cache_key_invalidation() {
        let base = icon_cache_key("C:\\a.lnk", 123, 456);
        assert_eq!(base.len(), 32);
        assert_eq!(base, icon_cache_key("C:\\a.lnk", 123, 456));
        // 路径 / 修改时间 / 大小任一变化都换键
        assert_ne!(base, icon_cache_key("C:\\b.lnk", 123, 456));
        assert_ne!(base, icon_cache_key("C:\\a.lnk", 124, 456));
        assert_ne!(base, icon_cache_key("C:\\a.lnk", 123, 457));
    }

    #[test]
    fn store_roundtrip() {
        let p = temp_store_path("rt");
        let mut s = ContainerStore::default();
        s.layout.push(entry("a", 10, 20));
        s.groups.push(group("g1", "组"));
        s.groups[0].item_paths.push("a".into());
        save_store_at(&p, &s).unwrap();
        let loaded = load_store_at(&p);
        assert_eq!(loaded.layout.len(), 1);
        assert_eq!(loaded.layout[0].x, 10);
        assert_eq!(loaded.layout[0].y, 20);
        assert_eq!(loaded.groups.len(), 1);
        assert_eq!(loaded.groups[0].item_paths, vec!["a".to_string()]);
        let _ = fs::remove_file(&p);
    }

    #[test]
    fn store_corruption_falls_back_to_bak() {
        let p = temp_store_path("corrupt");
        let s1 = {
            let mut s = ContainerStore::default();
            s.layout.push(entry("a", 1, 1));
            s
        };
        save_store_at(&p, &s1).unwrap();
        let s2 = {
            let mut s = ContainerStore::default();
            s.layout.push(entry("a", 2, 2));
            s
        };
        save_store_at(&p, &s2).unwrap(); // 覆盖前留 .bak（第一版）
        fs::write(&p, b"{{{garbage").unwrap();
        let loaded = load_store_at(&p);
        assert_eq!(loaded.layout[0].x, 1, "应回退到 .bak 的第一版");
        let _ = fs::remove_file(&p);
        let _ = fs::remove_file(format!("{}.bak", p.display()));
    }

    #[test]
    fn move_overwrites_same_path() {
        // 模拟 container_move_item 的合并语义
        let p = temp_store_path("move");
        let mut s = ContainerStore::default();
        s.layout.push(entry("a", 1, 1));
        save_store_at(&p, &s).unwrap();

        let mut s2 = load_store_at(&p);
        if let Some(e) = s2.layout.iter_mut().find(|e| e.path == "a") {
            e.x = 99;
            e.y = 88;
        }
        save_store_at(&p, &s2).unwrap();

        let loaded = load_store_at(&p);
        assert_eq!(loaded.layout.len(), 1, "同路径覆盖而非追加");
        assert_eq!((loaded.layout[0].x, loaded.layout[0].y), (99, 88));
        let _ = fs::remove_file(&p);
    }

    #[test]
    fn save_layout_merges_batch() {
        // 模拟 container_save_layout 的批量合并语义（新旧混合）
        let p = temp_store_path("batch");
        let mut s = ContainerStore::default();
        s.layout.push(entry("old", 5, 5));
        save_store_at(&p, &s).unwrap();

        let mut s2 = load_store_at(&p);
        for e in [entry("old", 7, 7), entry("new", 3, 3)] {
            if let Some(x) = s2.layout.iter_mut().find(|x| x.path == e.path) {
                x.x = e.x;
                x.y = e.y;
            } else {
                s2.layout.push(e);
            }
        }
        save_store_at(&p, &s2).unwrap();

        let loaded = load_store_at(&p);
        assert_eq!(loaded.layout.len(), 2);
        let old = loaded.layout.iter().find(|e| e.path == "old").unwrap();
        assert_eq!((old.x, old.y), (7, 7));
        let _ = fs::remove_file(&p);
    }

    #[test]
    fn group_crud() {
        let p = temp_store_path("group");
        let mut s = ContainerStore::default();
        s.groups.push(group("g1", "G"));
        save_store_at(&p, &s).unwrap();

        // add
        let mut s2 = load_store_at(&p);
        let g = s2.groups.iter_mut().find(|g| g.id == "g1").unwrap();
        g.item_paths.push("x".into());
        save_store_at(&p, &s2).unwrap();
        assert_eq!(
            load_store_at(&p).groups[0].item_paths,
            vec!["x".to_string()]
        );

        // remove
        let mut s3 = load_store_at(&p);
        let g = s3.groups.iter_mut().find(|g| g.id == "g1").unwrap();
        g.item_paths.retain(|i| i != "x");
        save_store_at(&p, &s3).unwrap();
        assert!(load_store_at(&p).groups[0].item_paths.is_empty());
        let _ = fs::remove_file(&p);
    }

    #[test]
    fn legacy_group_without_geometry_deserializes() {
        // 旧 containers.json 无几何/锁定/接管字段 → serde 默认
        let p = temp_store_path("legacy-group");
        fs::write(
            &p,
            br#"{"layout":[],"groups":[{"id":"g1","name":"G","item_paths":["a"]}]}"#,
        )
        .unwrap();
        let s = load_store_at(&p);
        assert_eq!(s.groups.len(), 1);
        assert_eq!(s.groups[0].w, 0);
        assert!(!s.desktop_icons_hidden);
        let n = normalize_group(s.groups[0].clone());
        assert_eq!((n.w, n.h), (320, 380));
        let _ = fs::remove_file(&p);
    }

    #[test]
    fn ensure_desktop_group_once() {
        let mut s = ContainerStore::default();
        assert!(ensure_desktop_group(&mut s));
        assert_eq!(s.groups[0].id, DESKTOP_GROUP_ID);
        assert!(!ensure_desktop_group(&mut s));
        assert_eq!(s.groups.len(), 1);
    }

    #[test]
    fn normalize_group_clamps_and_fills() {
        let n = normalize_group(group("g", "G"));
        assert_eq!((n.w, n.h), (320, 380));
        let tiny = normalize_group(GroupEntry {
            w: 10,
            h: 10,
            ..group("g", "G")
        });
        assert_eq!((tiny.w, tiny.h), (MIN_GROUP_W, MIN_GROUP_H));
        let huge = normalize_group(GroupEntry {
            w: 99_999,
            h: 99_999,
            ..group("g", "G")
        });
        assert_eq!((huge.w, huge.h), (MAX_GROUP_SIZE, MAX_GROUP_SIZE));
        let neg = normalize_group(GroupEntry {
            x: -5,
            y: -9,
            ..group("g", "G")
        });
        assert_eq!((neg.x, neg.y), (0, 0));
    }

    #[test]
    fn upsert_group_replaces_same_id() {
        let list = vec![group("g1", "A")];
        let out = upsert_group(
            &list,
            GroupEntry {
                name: "B".into(),
                ..group("g1", "A")
            },
        );
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].name, "B");
        let out2 = upsert_group(&out, group("g2", "C"));
        assert_eq!(out2.len(), 2);
    }

    #[test]
    fn next_group_geometry_avoids_overlap() {
        let viewport = (1536, 816);
        assert_eq!(next_group_geometry(&[], viewport), (48, 72));

        let desktop = default_desktop_group();
        let list = vec![desktop.clone()];
        let (x, y) = next_group_geometry(&list, viewport);
        assert!(group_fits(&list, x, y, viewport.0, viewport.1));
        assert!((x, y) != (desktop.x, desktop.y));

        // 连续新建多个分组时彼此不重叠
        let mut many = vec![desktop];
        for i in 0..4 {
            let (nx, ny) = next_group_geometry(&many, viewport);
            assert!(group_fits(&many, nx, ny, viewport.0, viewport.1));
            many.push(GroupEntry {
                id: format!("g{i}"),
                name: "G".into(),
                x: nx,
                y: ny,
                w: NEW_GROUP_W,
                h: NEW_GROUP_H,
                ..group("g0", "G")
            });
        }
    }

    fn temp_dir_path(name: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        let p = std::env::temp_dir().join(format!("lumina-fs-{name}-{n}"));
        // 上一轮测试若在清理前中断，残留目录会干扰断言
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    fn s(p: &std::path::Path) -> String {
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn fs_move_file_dir_and_guards() {
        let root = temp_dir_path("move");
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        // 文件移动：源消失、目标存在且内容一致
        fs::write(src_dir.join("a.txt"), b"hi").unwrap();
        let moved = fs_move(s(&src_dir.join("a.txt")), s(&dst_dir)).unwrap();
        assert_eq!(PathBuf::from(&moved), dst_dir.join("a.txt"));
        assert!(!src_dir.join("a.txt").exists());
        assert_eq!(fs::read(dst_dir.join("a.txt")).unwrap(), b"hi");

        // 目录移动：递归搬运子项
        let sub = src_dir.join("sub");
        fs::create_dir_all(sub.join("inner")).unwrap();
        fs::write(sub.join("inner/b.txt"), b"x").unwrap();
        fs_move(s(&sub), s(&dst_dir)).unwrap();
        assert!(dst_dir.join("sub/inner/b.txt").exists());
        assert!(!sub.exists());

        // 移进自身/子目录 → 拒绝
        assert!(fs_move(s(&dst_dir.join("sub")), s(&dst_dir.join("sub/inner"))).is_err());

        // 目标已存在同名项 → 拒绝
        fs::write(dst_dir.join("c.txt"), b"1").unwrap();
        fs::write(dst_dir.join("sub/inner/c.txt"), b"2").unwrap();
        assert!(fs_move(s(&dst_dir.join("sub/inner/c.txt")), s(&dst_dir)).is_err());

        // 已在目标目录内 → 幂等成功
        let same = fs_move(s(&dst_dir.join("a.txt")), s(&dst_dir)).unwrap();
        assert_eq!(PathBuf::from(same), dst_dir.join("a.txt"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn path_root_extracts_drive_root() {
        assert_eq!(
            path_root(Path::new("E:\\Games\\app.lnk")),
            Some(Path::new("E:\\"))
        );
        assert_eq!(path_root(Path::new("E:\\")), Some(Path::new("E:\\")));
        assert_eq!(path_root(Path::new("app.lnk")), None);
    }

    #[test]
    fn offline_drive_path_is_treated_as_present() {
        // 文件与盘符根都不存在 → 磁盘未挂载，按存在处理，避免误删
        assert!(exists_or_offline_with(
            Path::new("E:\\Games\\app.lnk"),
            |_| { false }
        ));
    }

    #[test]
    fn missing_path_on_present_drive_is_missing() {
        // 盘符根存在但文件缺失 → 真正缺失，应被剔除
        assert!(!exists_or_offline_with(
            Path::new("E:\\Games\\app.lnk"),
            |p| p == Path::new("E:\\")
        ));
    }

    #[test]
    fn existing_path_is_present() {
        assert!(exists_or_offline_with(Path::new("E:\\a.lnk"), |_| true));
    }

    #[test]
    fn relative_missing_path_is_missing() {
        assert!(!exists_or_offline_with(Path::new("app.lnk"), |_| false));
    }
}
