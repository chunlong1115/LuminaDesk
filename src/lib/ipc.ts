import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/**
 * 全部 invoke/event 的类型化封装（唯一 IPC 入口）。
 * 跨窗口状态一致性：Rust 持久化为唯一数据源，写操作 → invoke → 落盘 → emit 广播。
 */

// ---- 类型 ----

export interface ContainerItem {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified: number;
}

export interface LayoutEntry {
  path: string;
  x: number;
  y: number;
}

export interface GroupEntry {
  id: string;
  name: string;
  /** 盒子几何（逻辑像素） */
  x: number;
  y: number;
  w: number;
  h: number;
  locked: boolean;
  item_paths: string[];
}

export interface StatsSample {
  cpu_percent: number;
  mem_used_bytes: number;
  mem_total_bytes: number;
}

/** 浮层可点击区（物理像素、客户区坐标；与 Rust utils::hit_test::HitRegion 对齐） */
export interface HitRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type WidgetKind = "clock" | "date" | "notes" | "todo" | "cpuMem" | "music";

/** 组件配置（与 Rust commands::widgets::WidgetConfig 对齐） */
export interface WidgetConfig {
  id: string;
  kind: WidgetKind;
  x: number;
  y: number;
  /** 盒子宽高（逻辑像素；旧持久化文件由 Rust 回填默认值） */
  w: number;
  h: number;
  /** 折叠为胶囊态 */
  collapsed: boolean;
  /** 锁定位置/尺寸（防误拖动；仍可折叠） */
  locked: boolean;
  /** 用户自定义名称；空时按 kind 显示默认标签 */
  name?: string;
}

/** 便签（与 Rust commands::widgets::NoteItem 对齐） */
export interface NoteItem {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
}

/** 待办（与 Rust commands::widgets::TodoItem 对齐） */
export interface TodoItem {
  id: string;
  text: string;
  done: boolean;
}

/** 全局媒体会话快照（与 Rust media::MediaSnapshot 对齐） */
export interface MediaSnapshot {
  has_session: boolean;
  track_id: string;
  title: string;
  artist: string;
  album: string;
  playing: boolean;
  position_ms: number;
  duration_ms: number;
  /** 缺省 = 未变化（沿用上次封面）；null = 明确无封面；string = data URL */
  artwork?: string | null;
}

// ---- 命令 ----

export async function ping(): Promise<string> {
  return invoke("ping");
}

export async function layerStatus(): Promise<string> {
  return invoke("layer_status");
}

export async function layerAttachNow(): Promise<string> {
  return invoke("layer_attach_now");
}

export async function layerDetachNow(): Promise<string> {
  return invoke("layer_detach_now");
}

export async function desktopMenuSet(enabled: boolean): Promise<boolean> {
  return invoke("desktop_menu_set", { enabled });
}

export async function desktopMenuGet(): Promise<boolean> {
  return invoke("desktop_menu_get");
}

/** 双击桌面空白处隐藏/显示（与右键替换共用鼠标钩子） */
export async function quickHideSet(enabled: boolean): Promise<boolean> {
  return invoke("quick_hide_set", { enabled });
}

export async function quickHideGet(): Promise<boolean> {
  return invoke("quick_hide_get");
}

/** 开机自启：当前是否已按本程序路径写入 HKCU Run */
export async function autostartGet(): Promise<boolean> {
  return invoke("autostart_get");
}

/** 开机自启：开启/关闭（返回最终状态） */
export async function autostartSet(enabled: boolean): Promise<boolean> {
  return invoke("autostart_set", { enabled });
}

export async function statsSubscribe(enabled: boolean): Promise<number> {
  return invoke("stats_subscribe", { enabled });
}

/** 浮层：上报最新可点击区（整体替换，物理像素） */
export async function hitTestSetRegions(regions: HitRegion[]): Promise<void> {
  return invoke("hit_test_set_regions", { regions });
}

/** 浮层：便签/待办输入激活切换（摘/挂 WS_EX_NOACTIVATE + 抢键盘焦点） */
export async function widgetsSetActive(active: boolean): Promise<void> {
  return invoke("widgets_set_active", { active });
}

/** 浮层：拖动/缩放命中锁（置位期间整窗可点，指针越出组件矩形不中断拖动） */
export async function widgetsHitLock(locked: boolean): Promise<void> {
  return invoke("widgets_hit_lock", { locked });
}

// ---- 组件配置（widgets.json） ----

export async function widgetsList(): Promise<WidgetConfig[]> {
  return invoke("widgets_list");
}

export async function widgetsUpsert(config: WidgetConfig): Promise<WidgetConfig[]> {
  return invoke("widgets_upsert", { config });
}

export async function widgetsRemove(id: string): Promise<WidgetConfig[]> {
  return invoke("widgets_remove", { id });
}

// ---- 全局媒体会话（SMTC） ----

export async function mediaGet(): Promise<MediaSnapshot> {
  return invoke("media_get");
}

/** 订阅引用计数（>0 时 Rust 侧工作线程存活） */
export async function mediaSubscribe(enabled: boolean): Promise<number> {
  return invoke("media_subscribe", { enabled });
}

export async function mediaPlayPause(): Promise<void> {
  return invoke("media_play_pause");
}

export async function mediaNext(): Promise<void> {
  return invoke("media_next");
}

export async function mediaPrevious(): Promise<void> {
  return invoke("media_previous");
}

// ---- 便签 CRUD ----

export async function notesList(): Promise<NoteItem[]> {
  return invoke("notes_list");
}

export async function notesUpsert(note: NoteItem): Promise<NoteItem[]> {
  return invoke("notes_upsert", { note });
}

export async function notesRemove(id: string): Promise<NoteItem[]> {
  return invoke("notes_remove", { id });
}

// ---- 待办 CRUD ----

export async function todosList(): Promise<TodoItem[]> {
  return invoke("todos_list");
}

export async function todosUpsert(todo: TodoItem): Promise<TodoItem[]> {
  return invoke("todos_upsert", { todo });
}

export async function todosRemove(id: string): Promise<TodoItem[]> {
  return invoke("todos_remove", { id });
}

export async function containerListItems(): Promise<ContainerItem[]> {
  return invoke("container_list_items");
}

export async function containerMoveItem(
  path: string,
  x: number,
  y: number,
): Promise<void> {
  return invoke("container_move_item", { path, x, y });
}

export async function containerSaveLayout(entries: LayoutEntry[]): Promise<void> {
  return invoke("container_save_layout", { entries });
}

export async function containerLoadLayout(): Promise<LayoutEntry[]> {
  return invoke("container_load_layout");
}

export async function containerOpenItem(path: string): Promise<void> {
  return invoke("container_open_item", { path });
}

export async function containerRevealItem(path: string): Promise<void> {
  return invoke("container_reveal_item", { path });
}

export async function containerIcon(path: string): Promise<string> {
  return invoke("container_icon", { path });
}

/** 通用目录列表：返回指定路径下的文件/文件夹（用于 Dock 文件夹堆叠预览） */
export async function listDirectory(path: string): Promise<ContainerItem[]> {
  return invoke("list_directory", { path });
}

/** 文件/文件夹重命名：返回新的完整路径 */
export async function fsRename(oldPath: string, newName: string): Promise<string> {
  return invoke("fs_rename", { oldPath, newName });
}

/** 删除文件或文件夹（永久删除） */
export async function fsDelete(path: string): Promise<void> {
  return invoke("fs_delete", { path });
}

/** 移动文件/文件夹到目标目录，返回新路径 */
export async function fsMove(src: string, dstDir: string): Promise<string> {
  return invoke("fs_move", { src, dstDir });
}

/** 批量校验路径是否存在（Dock 幽灵项自愈），返回与入参等长的布尔数组 */
export async function fsExists(paths: string[]): Promise<boolean[]> {
  return invoke("fs_exists", { paths });
}

/** 拥有可见窗口的运行中应用（exe 名 + AUMID 双轨匹配） */
export interface RunningApp {
  exe_name: string;
  aumid: string | null;
}

/** 快捷方式/普通项的目标匹配标识 */
export interface ShortcutTarget {
  exe_name: string;
  aumid: string | null;
}

/** 拥有可见窗口的进程 + AUMID 集合（双轨匹配） */
export async function runningWindowApps(): Promise<RunningApp[]> {
  return invoke("running_window_apps");
}

/** 快捷方式目标 exe 名 + AUMID（双轨匹配） */
export async function shortcutTargetName(path: string): Promise<ShortcutTarget> {
  return invoke("shortcut_target_name", { path });
}

/** 某个应用的可见顶层窗口（Dock 悬停预览） */
export interface WindowInfo {
  hwnd: number;
  title: string;
}

/** 窗口缩略图（base64 PNG） */
export interface WindowThumb {
  width: number;
  height: number;
  png: string;
}

/** 指定应用（exe 名或 AUMID）的可见窗口列表（最前优先） */
export async function windowList(
  exeName: string,
  aumid: string | null,
): Promise<WindowInfo[]> {
  return invoke("window_list", { exeName, aumid });
}

/** 窗口缩略图（base64 PNG）；窗口失效或抓取失败返回 null */
export async function windowThumbnail(hwnd: number): Promise<WindowThumb | null> {
  return invoke("window_thumbnail", { hwnd });
}

/** 激活（前置）指定窗口，最小化会先还原 */
export async function activateWindow(hwnd: number): Promise<void> {
  return invoke("activate_window", { hwnd });
}

export async function groupList(): Promise<GroupEntry[]> {
  return invoke("group_list");
}

export async function groupCreate(name: string): Promise<GroupEntry[]> {
  return invoke("group_create", { name });
}

export async function groupUpdate(group: GroupEntry): Promise<GroupEntry[]> {
  return invoke("group_update", { group });
}

export async function groupRemove(id: string): Promise<GroupEntry[]> {
  return invoke("group_remove", { id });
}

export async function groupAddItem(groupId: string, path: string): Promise<GroupEntry[]> {
  return invoke("group_add_item", { groupId, path });
}

export async function groupRemoveItem(groupId: string, path: string): Promise<GroupEntry[]> {
  return invoke("group_remove_item", { groupId, path });
}

/** 是否已接管桌面（隐藏系统图标） */
export async function desktopIconsGet(): Promise<boolean> {
  return invoke("desktop_icons_get");
}

export async function desktopIconsSet(hidden: boolean): Promise<boolean> {
  return invoke("desktop_icons_set", { hidden });
}

// ---- 事件 ----

export const EVENTS = {
  layerChanged: "lumina://layer-changed",
  statsSample: "lumina://stats-sample",
  displayChanged: "lumina://display-changed",
  fsChanged: "lumina://fs-changed",
  containersChanged: "lumina://containers-changed",
  groupsChanged: "lumina://groups-changed",
  desktopIconsChanged: "lumina://desktop-icons-changed",
  widgetsChanged: "lumina://widgets-changed",
  mediaChanged: "lumina://media-changed",
  reattachLimit: "lumina://reattach-limit",
  desktopMenuClick: "lumina://desktop-menu-click",
  desktopQuickHide: "lumina://desktop-quick-hide",
} as const;

export interface DesktopQuickHidePayload {
  /** true = 桌面空白处双击；false = 托盘菜单触发（不受接管状态限制） */
  onDesktop?: boolean;
}

export interface DesktopMenuClickPayload {
  x: number;
  y: number;
}

export function onEvent<T>(name: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  return listen<T>(name, (e) => cb(e.payload));
}
