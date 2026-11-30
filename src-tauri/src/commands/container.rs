//! 容器命令：桌面项只读列表、虚拟移动（不改文件）、布局持久化、打开/定位、虚拟分组。

use std::fs;
use std::path::{Component, Path, PathBuf};

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, SelectObject, BITMAPINFO,
    BITMAPINFOHEADER, DIB_RGB_COLORS,
};
use windows::Win32::UI::Shell::{
    FOLDERID_Desktop, SHGetFileInfoW, SHGetKnownFolderPath, KF_FLAG_DEFAULT, SHFILEINFOW,
    SHGFI_ICON, SHGFI_SMALLICON,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DrawIconEx, FindWindowExW, ShowWindow, DI_NORMAL, SW_HIDE, SW_SHOW,
};

use crate::persistence::{atomic_write, load_with_fallback};

/// 分组/接管状态变更广播（控制台 → 桌面浮层）
pub const GROUPS_CHANGED: &str = "lumina://groups-changed";
pub const DESKTOP_ICONS_CHANGED: &str = "lumina://desktop-icons-changed";

/// 内置「桌面」分组 id：展示所有未归组项，不可删除
pub const DESKTOP_GROUP_ID: &str = "desktop";

/// 分组盒子尺寸约束
pub const MIN_GROUP_W: i32 = 220;
pub const MIN_GROUP_H: i32 = 160;
pub const MAX_GROUP_SIZE: i32 = 3000;

/// 容器布局条目（物理像素；虚拟移动不改动文件本身）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayoutEntry {
    pub path: String,
    pub x: i32,
    pub y: i32,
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
}

/// 容器持久化数据（containers.json）
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ContainerStore {
    pub layout: Vec<LayoutEntry>,
    pub groups: Vec<GroupEntry>,
    /// 是否隐藏了系统桌面图标（接管桌面）
    #[serde(default)]
    pub desktop_icons_hidden: bool,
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
    load_with_fallback(path).unwrap_or_default()
}

/// 纯函数：原子写入指定路径——可单测
pub(crate) fn save_store_at(path: &std::path::Path, store: &ContainerStore) -> Result<(), String> {
    atomic_write(path, store).map_err(|e| e.to_string())
}

fn load_store(app: &AppHandle) -> ContainerStore {
    store_path(app)
        .ok()
        .map(|p| load_store_at(&p))
        .unwrap_or_default()
}

fn save_store(app: &AppHandle, store: &ContainerStore) -> Result<(), String> {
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
    items.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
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
    let mut store = load_store(&app);
    if let Some(entry) = store.layout.iter_mut().find(|e| e.path == path) {
        entry.x = x;
        entry.y = y;
    } else {
        store.layout.push(LayoutEntry { path, x, y });
    }
    save_store(&app, &store)
}

/// 批量保存布局（拖拽结束后一次落盘，减少 IO）
#[tauri::command]
pub fn container_save_layout(app: AppHandle, entries: Vec<LayoutEntry>) -> Result<(), String> {
    let mut store = load_store(&app);
    for e in entries {
        if let Some(existing) = store.layout.iter_mut().find(|x| x.path == e.path) {
            existing.x = e.x;
            existing.y = e.y;
        } else {
            store.layout.push(e);
        }
    }
    save_store(&app, &store)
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

/// 新建分组的级联坐标（避免全部叠在一起）
pub(crate) fn next_group_geometry(groups: &[GroupEntry]) -> (i32, i32) {
    let n = groups.len() as i32;
    (48 + (n % 6) * 32, 72 + (n % 6) * 32)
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
    let mut store = load_store(app);
    let added = ensure_desktop_group(&mut store);
    let normalized: Vec<GroupEntry> = store.groups.iter().cloned().map(normalize_group).collect();
    if added || normalized != store.groups {
        store.groups = normalized.clone();
        save_store(app, &store)?;
    }
    Ok(normalized)
}

// ---- 分组命令 ----

#[tauri::command]
pub fn group_list(app: AppHandle) -> Vec<GroupEntry> {
    groups_normalized(&app).unwrap_or_default()
}

#[tauri::command]
pub fn group_create(app: AppHandle, name: String) -> Result<Vec<GroupEntry>, String> {
    let mut store = load_store(&app);
    ensure_desktop_group(&mut store);
    let (x, y) = next_group_geometry(&store.groups);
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
    });
    save_store(&app, &store)?;
    let groups = store.groups;
    let _ = app.emit(GROUPS_CHANGED, groups.clone());
    Ok(groups)
}

/// 整组保存（拖动/缩放/锁定/重命名都走这里）
#[tauri::command]
pub fn group_update(app: AppHandle, group: GroupEntry) -> Result<Vec<GroupEntry>, String> {
    if group.id.trim().is_empty() {
        return Err("group id is empty".into());
    }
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
}

#[tauri::command]
pub fn group_remove(app: AppHandle, id: String) -> Result<Vec<GroupEntry>, String> {
    if id == DESKTOP_GROUP_ID {
        return Err("默认桌面分组不可删除".into());
    }
    let mut store = load_store(&app);
    ensure_desktop_group(&mut store);
    store.groups.retain(|g| g.id != id);
    save_store(&app, &store)?;
    let groups = store.groups;
    let _ = app.emit(GROUPS_CHANGED, groups.clone());
    Ok(groups)
}

#[tauri::command]
pub fn group_add_item(
    app: AppHandle,
    group_id: String,
    path: String,
) -> Result<Vec<GroupEntry>, String> {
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
}

#[tauri::command]
pub fn group_remove_item(
    app: AppHandle,
    group_id: String,
    path: String,
) -> Result<Vec<GroupEntry>, String> {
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
    set_desktop_icons_visible(!hidden)?;
    let mut store = load_store(&app);
    store.desktop_icons_hidden = hidden;
    save_store(&app, &store)?;
    let _ = app.emit(DESKTOP_ICONS_CHANGED, hidden);
    Ok(hidden)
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

// ---- 图标提取（shell 图标 → 32x32 PNG base64） ----

#[tauri::command]
pub fn container_icon(path: String) -> Result<String, String> {
    let r = icon_png_base64(&path);
    match &r {
        Ok(b64) => log::info!("icon ok: {path} len={}", b64.len()),
        Err(e) => log::warn!("icon fail: {path}: {e}"),
    }
    r
}

fn icon_png_base64(path: &str) -> Result<String, String> {
    unsafe {
        let wide: Vec<u16> = path.encode_utf16().chain([0]).collect();
        let mut info = SHFILEINFOW::default();
        // 返回 0 表示失败（成功返回 hIcon 相关标志位；用 SHGFI_ICON 时非零即可）
        let r = SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES(0),
            Some(&mut info),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_SMALLICON,
        );
        if r == 0 || info.hIcon.0.is_null() {
            log::warn!("icon: SHGetFileInfoW failed for {path}");
            return Err("SHGetFileInfoW failed".into());
        }
        let hicon = windows::Win32::UI::WindowsAndMessaging::HICON(info.hIcon.0);

        const S: usize = 32;
        let header = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: S as i32,
            biHeight: S as i32, // bottom-up（GDI 绘制不支持 top-down DIB——实测画不上去）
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
        std::ptr::write_bytes(bits as *mut u8, 0, S * S * 4);
        let old = SelectObject(memdc, hbm.into());
        // 清底 + 绘制图标
        let _ = DrawIconEx(memdc, 0, 0, hicon, S as i32, S as i32, 0, None, DI_NORMAL);
        // 注意：DIB section 是直写缓冲，DrawIconEx 后 bits 已含内容；
        // 不要调用 GetDIBits 读回（实测会清零 DIB 自身缓冲——未定义行为）
        // BGRA(bottom-up) → RGBA(top-down)：按行从底到顶翻转
        let raw = std::slice::from_raw_parts(bits as *const u8, S * S * 4);
        let mut rgba = Vec::with_capacity(S * S * 4);
        for row in (0..S).rev() {
            let start = row * S * 4;
            for px in raw[start..start + S * 4].chunks_exact(4) {
                rgba.extend_from_slice(&[px[2], px[1], px[0], px[3]]);
            }
        }
        SelectObject(memdc, old);
        let _ = DeleteObject(hbm.into());
        let _ = DeleteDC(memdc);

        let img = image::RgbaImage::from_raw(S as u32, S as u32, rgba).ok_or_else(|| {
            log::warn!("icon: RgbaImage::from_raw failed for {path}");
            "RgbaImage::from_raw failed".to_string()
        })?;
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        Ok(base64::engine::general_purpose::STANDARD.encode(out.into_inner()))
    }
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
        }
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
    fn next_group_geometry_cascades() {
        assert_eq!(next_group_geometry(&[]), (48, 72));
        let list: Vec<_> = (0..7).map(|i| group(&format!("g{i}"), "G")).collect();
        // 每 6 个循环一轮
        assert_eq!(next_group_geometry(&list), next_group_geometry(&list[..1]));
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
