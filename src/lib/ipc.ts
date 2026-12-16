import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { GlassTexture } from "./glass";

export type { GlassTexture };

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
  /** 所属显示器（v2；旧数据由 Rust 迁移为 primary） */
  display_id?: string;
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
  /** 所属显示器（v2；旧数据由 Rust 迁移为 primary） */
  display_id?: string;
}

/** Dock 配置（与 Rust commands::dock::DockStore 字段对齐） */
export interface DockConfig {
  schema_version?: number;
  enabled: boolean;
  items: string[];
  /** 是否已用桌面图标播种过（只自动播种一次） */
  initialized: boolean;
  auto_hide: boolean;
  /** 图标尺寸：40 / 44 / 48 */
  icon_size: number;
  /** 悬停磁吸放大 */
  magnification: boolean;
  /** 悬浮模式：浮于普通窗口之上（chrome-0）；false = 桌面带模式 */
  floating: boolean;
}

/** 顶部信息条配置（与 Rust commands::topbar::TopBarSettings 字段对齐） */
export interface TopBarConfig {
  schema_version?: number;
  enabled: boolean;
  /** top / bottom */
  position: string;
  /** 目标显示器（primary 或 display 注册表 id） */
  display_id: string;
  /** 信息条高度（逻辑像素） */
  height: number;
  /** 模块顺序：clock / media / stats / quick */
  modules: string[];
  /** 全屏应用前台时自动隐藏 */
  auto_hide_fullscreen: boolean;
}

/** 天气位置（与 Rust commands::weather::WeatherLocation 对齐；只存本地） */
export interface WeatherLocation {
  name: string;
  latitude: number;
  longitude: number;
  country?: string;
  admin1?: string;
  timezone?: string;
}

/** 当前天气（WMO 天气代码；备用源描述可能非空） */
export interface WeatherCurrent {
  temp_c: number;
  code: number;
  is_day: boolean;
  humidity: number;
  wind_kph: number;
  high_c: number;
  low_c: number;
  description?: string;
}

export interface WeatherDay {
  /** YYYY-MM-DD */
  date: string;
  code: number;
  high_c: number;
  low_c: number;
  precip_prob: number;
}

/** 天气缓存（v1；30 分钟有效期） */
export interface WeatherCache {
  fetched_at: number;
  expires_at: number;
  source: string;
  current: WeatherCurrent;
  daily: WeatherDay[];
}

/** 天气快照（与 Rust commands::weather::WeatherSnapshot 对齐） */
export interface WeatherSnapshot {
  location: WeatherLocation | null;
  cache: WeatherCache | null;
  failure_count: number;
  next_retry_at: number;
  /** 缓存已过期（展示离线缓存时标注更新时间） */
  stale: boolean;
}

export interface WeatherRefreshResult {
  snapshot: WeatherSnapshot;
  refreshed: boolean;
  error: string | null;
}

/** 地理编码候选城市 */
export interface CityHit {
  id: number;
  name: string;
  country: string;
  admin1: string;
  latitude: number;
  longitude: number;
  timezone: string;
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

/** 浮层窗口 label：命中区/拖动锁按 label 在 Rust 侧隔离 */
export const WIDGETS_WINDOW_LABEL = "widgets-0";
export const CHROME_WINDOW_LABEL = "chrome-0";

export type WidgetKind =
  | "clock"
  | "date"
  | "notes"
  | "todo"
  | "cpuMem"
  | "music"
  | "weather";

/** 单卡外观覆盖（与 Rust commands::widgets::WidgetStyle 对齐；空字段 = 跟随全局） */
export interface WidgetStyle {
  accent_color?: string;
  text_color?: string;
  font_family?: string;
  /** glass / solid / none */
  material?: "glass" | "solid" | "none";
  /** 圆角（逻辑像素） */
  radius?: number;
  /** 整体不透明度 0-100 */
  opacity?: number;
}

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
  /** 所属显示器（v2；旧数据由 Rust 迁移为 primary） */
  display_id?: string;
  /** 单卡外观覆盖；空对象表示全部跟随全局 */
  style?: WidgetStyle;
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

/** 应用设置 v2（与 Rust persistence::models::Settings 对齐） */
export interface AppSettings {
  schema_version: number;
  desktop_layer_enabled: boolean;
  container_opacity: number;
  theme_mode: "light" | "dark" | "system" | string;
  accent_color: string;
  selected_icon_background: "light" | "dark" | string;
  icon_opacity: number;
  label_opacity: number;
  icon_glow: boolean;
  hide_extension: boolean;
  font_family: string;
  font_size: number;
  grid_width: number;
  grid_height: number;
  glass_enabled: boolean;
  glass_tier: "auto" | "high" | "balanced" | "performance" | string;
  selected_glass: boolean;
  backup_enabled: boolean;
  backup_retention: number;
  preferred_display: "primary" | "cursor" | string;
  secondary_display_enabled: boolean;
  desktop_menu_enabled: boolean;
  quick_hide_enabled: boolean;
}

/** 配置健康状态（只读模式用于 UI 提示） */
export interface ConfigStatus {
  read_only: boolean;
  schema_version: number;
  reason: string | null;
  config_dir: string | null;
}

/** 物理像素矩形（虚拟桌面绝对坐标） */
export interface RectPx {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 工作区相对整屏的缩进（任务栏/停靠栏） */
export interface DisplayInsets {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 单台显示器（与 Rust display::DisplayInfo 对齐） */
export interface DisplayInfo {
  /** 稳定标识（跨会话：设备名优先） */
  id: string;
  device_name: string;
  name: string;
  primary: boolean;
  /** 整屏边界（物理像素） */
  bounds: RectPx;
  /** 工作区（物理像素，已扣除任务栏） */
  work_area: RectPx;
  dpi: number;
  /** 缩放因子（dpi / 96） */
  scale_factor: number;
  last_seen: number;
}

/** 显示器注册表快照（`lumina://display-changed` 的 payload） */
export interface DisplaySnapshot {
  displays: DisplayInfo[];
  primary_id: string | null;
  virtual_bounds: RectPx | null;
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

/** 读取完整设置快照（Rust 为唯一数据源） */
export async function settingsGet(): Promise<AppSettings> {
  return invoke("settings_get");
}

/** 合并式更新设置；未知字段忽略，只读模式下会拒绝 */
export async function settingsPatch(
  patch: Partial<AppSettings>,
): Promise<AppSettings> {
  return invoke("settings_patch", { patch });
}

/** 打开控制台（已存在则聚焦） */
export async function openControl(): Promise<void> {
  return invoke("open_control");
}

/** 配置迁移/只读状态 */
export async function configStatus(): Promise<ConfigStatus> {
  return invoke("config_status");
}

/** 共享壁纸纹理（每屏一张，前端按虚拟桌面坐标裁剪到各玻璃面板） */
export async function glassGet(): Promise<GlassTexture> {
  return invoke("glass_get");
}

/** 强制重新采样壁纸纹理并广播 `lumina://glass-changed` */
export async function glassRefresh(): Promise<GlassTexture> {
  return invoke("glass_refresh");
}

/** 显示器注册表快照（枚举 + 工作区 + DPI + 稳定标识） */
export async function displayList(): Promise<DisplaySnapshot> {
  return invoke("display_list");
}

/** 手动重新枚举显示器并广播 `lumina://display-changed` */
export async function displayRefresh(): Promise<DisplaySnapshot> {
  return invoke("display_refresh");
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

/** 浮层：上报最新可点击区（整体替换，物理像素；label 区分浮层窗口） */
export async function hitTestSetRegions(
  label: string,
  regions: HitRegion[],
): Promise<void> {
  return invoke("hit_test_set_regions", { label, regions });
}

/** 浮层：便签/待办输入激活切换（摘/挂 WS_EX_NOACTIVATE + 抢键盘焦点） */
export async function widgetsSetActive(active: boolean): Promise<void> {
  return invoke("widgets_set_active", { active });
}

/** 浮层：拖动/缩放命中锁（置位期间该窗口整窗可点，指针越出组件矩形不中断拖动） */
export async function widgetsHitLock(label: string, locked: boolean): Promise<void> {
  return invoke("widgets_hit_lock", { label, locked });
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

// ---- 音频频谱（WASAPI 环回；只输出能量电平，不录音/不落盘） ----

export interface SpectrumSnapshot {
  /** 是否成功连接默认输出端点 */
  has_source: boolean;
  /** 当前是否无可闻输出（静音/暂停/无数据） */
  silent: boolean;
  /** 频段数（= levels.length） */
  bands: number;
  /** 各频段电平 0..1（低频 → 高频） */
  levels: number[];
}

export async function spectrumGet(): Promise<SpectrumSnapshot> {
  return invoke("spectrum_get");
}

/** 订阅引用计数（>0 时 Rust 侧采集线程存活；按需采集） */
export async function spectrumSubscribe(enabled: boolean): Promise<number> {
  return invoke("spectrum_subscribe", { enabled });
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

// ---- Dock ----

/** 读取 Dock 配置；null 表示 dock.json 不存在或不可读（用于一次性旧数据迁移） */
export async function dockGet(): Promise<DockConfig | null> {
  return invoke("dock_get");
}

/** 全量保存 Dock 配置：Rust 校验归一、原子写入并广播 dock-changed */
export async function dockSave(config: DockConfig): Promise<DockConfig> {
  return invoke("dock_save", { config });
}

// ---- 顶部信息条配置（topbar.json） ----

export async function topbarGet(): Promise<TopBarConfig> {
  return invoke("topbar_get");
}

/** 全量保存顶部信息条配置：Rust 校验归一、原子写入、应用窗口并广播 */
export async function topbarSave(config: TopBarConfig): Promise<TopBarConfig> {
  return invoke("topbar_save", { config });
}

// ---- 天气（weather.json；Open-Meteo 主源 + wttr.in 备用） ----

/** 读取天气快照（不发起网络请求） */
export async function weatherGet(): Promise<WeatherSnapshot> {
  return invoke("weather_get");
}

/** 城市搜索（Open-Meteo 地理编码，免密钥） */
export async function weatherSearchCity(query: string): Promise<CityHit[]> {
  return invoke("weather_search_city", { query });
}

/** 保存城市：清空旧缓存并重置退避 */
export async function weatherSetLocation(
  location: WeatherLocation,
): Promise<WeatherSnapshot> {
  return invoke("weather_set_location", { location });
}

/** 刷新天气：force=false 命中缓存/退避期直接返回；force=true 手动立即重试 */
export async function weatherRefresh(force = false): Promise<WeatherRefreshResult> {
  return invoke("weather_refresh", { force });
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
  dockChanged: "lumina://dock-changed",
  topbarChanged: "lumina://topbar-changed",
  weatherChanged: "lumina://weather-changed",
  mediaChanged: "lumina://media-changed",
  spectrumChanged: "lumina://spectrum-changed",
  settingsChanged: "lumina://settings-changed",
  glassChanged: "lumina://glass-changed",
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
