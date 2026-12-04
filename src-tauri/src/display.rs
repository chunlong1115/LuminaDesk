//! 显示器抽象（M1-08a）：显示器枚举、稳定标识、工作区、DPI 与变化事件。
//!
//! 约定：
//! - 显示器边界/工作区为**物理像素**（虚拟桌面绝对坐标，允许负坐标）。
//! - 屏内布局持久化为「display_id + 屏内逻辑坐标」，逻辑坐标由 `scale_factor` 折算。
//! - 工作区逐屏取 `MONITORINFO.rcWork`，**不以全局 `SPI_GETWORKAREA` 为唯一来源**
//!   （不同屏任务栏位置/高度不同，全局值只覆盖主屏）。
//! - 枚举失败（RDP 早期、explorer 未就绪）时返回空表，调用方自行兜底；
//!   稳定标识优先取设备名，缺失时用「序号 + 分辨率 + 位置」组合。
//!
//! 注册表为进程内缓存：显示器拓扑由系统实时提供，不写盘；跨会话恢复所需的
//! `last_seen` 记录在内存中，布局恢复（M1-08b）再决定是否持久化。

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use windows::core::BOOL;
use windows::Win32::Foundation::{LPARAM, RECT, TRUE};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::MONITORINFOF_PRIMARY;

/// 物理像素矩形（虚拟桌面绝对坐标；宽高恒为正）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct RectPx {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl RectPx {
    pub fn right(&self) -> i32 {
        self.x.saturating_add(self.width)
    }

    pub fn bottom(&self) -> i32 {
        self.y.saturating_add(self.height)
    }

    pub fn is_valid(&self) -> bool {
        self.width > 0 && self.height > 0
    }

    fn from_rect(r: &RECT) -> Self {
        Self {
            x: r.left,
            y: r.top,
            width: (r.right - r.left).max(0),
            height: (r.bottom - r.top).max(0),
        }
    }
}

/// 工作区相对显示器边界的缩进（任务栏/停靠栏）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Insets {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// 单台显示器快照
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DisplayInfo {
    /// 稳定标识（跨会话：优先设备名；缺失时用几何组合）
    pub id: String,
    /// 系统设备名，如 `\\.\DISPLAY1`
    pub device_name: String,
    /// 展示名（去前缀的设备名）
    pub name: String,
    pub primary: bool,
    /// 显示器整屏边界（物理像素）
    pub bounds: RectPx,
    /// 工作区（物理像素，已扣除任务栏）
    pub work_area: RectPx,
    /// 有效 DPI（96 = 100%）
    pub dpi: u32,
    /// 缩放因子（dpi / 96）
    pub scale_factor: f64,
    /// 最近一次枚举到的 Unix 毫秒时间戳
    pub last_seen: u64,
}

impl DisplayInfo {
    /// 工作区相对整屏的缩进；工作区非法时回退整屏（缩进全 0）
    pub fn work_area_insets(&self) -> Insets {
        let work = if self.work_area.is_valid() {
            self.work_area
        } else {
            self.bounds
        };
        Insets {
            left: (work.x - self.bounds.x).max(0),
            top: (work.y - self.bounds.y).max(0),
            right: (self.bounds.right() - work.right()).max(0),
            bottom: (self.bounds.bottom() - work.bottom()).max(0),
        }
    }

    /// 工作区的屏内逻辑几何 `(x, y, width, height)`
    pub fn logical_work_area(&self) -> (f64, f64, f64, f64) {
        let work = if self.work_area.is_valid() {
            self.work_area
        } else {
            self.bounds
        };
        let s = self.scale_factor.max(0.1);
        (
            work.x as f64 / s,
            work.y as f64 / s,
            work.width as f64 / s,
            work.height as f64 / s,
        )
    }
}

/// 显示器注册表快照（供 IPC 与毛玻璃裁剪使用）
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DisplaySnapshot {
    pub displays: Vec<DisplayInfo>,
    /// 主屏稳定标识（恒指向 `displays` 中的主屏；空表为 None）
    pub primary_id: Option<String>,
    /// 全部显示器边界的并集（虚拟桌面范围；空表为 None）
    pub virtual_bounds: Option<RectPx>,
}

/// 枚举原始结果（未分配稳定标识）
struct RawMonitor {
    device_name: String,
    bounds: RectPx,
    work_area: RectPx,
    primary: bool,
    dpi: u32,
}

/// 设备名清洗：去 `\\.\` 前缀，只保留字母数字与 `-_`
fn sanitize_token(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    let stripped = lower.strip_prefix("\\\\.\\").unwrap_or(&lower);
    stripped
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect()
}

/// 稳定标识：设备名优先（跨分辨率/位置变化保持）；缺失时用几何组合
pub fn stable_display_id(device_name: &str, index: usize, bounds: RectPx) -> String {
    let token = sanitize_token(device_name);
    if token.is_empty() {
        format!(
            "geo-{}-{}x{}-{}_{}",
            index,
            bounds.width.max(0),
            bounds.height.max(0),
            bounds.x,
            bounds.y
        )
    } else {
        format!("disp-{token}")
    }
}

/// 标识去重：重复时追加 `-2`、`-3`…
fn unique_id(base: String, used: &mut HashSet<String>) -> String {
    if used.insert(base.clone()) {
        return base;
    }
    let mut n = 2;
    loop {
        let candidate = format!("{base}-{n}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        n += 1;
    }
}

/// DPI → 缩放因子；非法值（0、异常大）回退 1.0
pub fn scale_from_dpi(dpi: u32) -> f64 {
    if (48..=480).contains(&dpi) {
        dpi as f64 / 96.0
    } else {
        1.0
    }
}

/// 显示器拓扑是否等价（忽略 `last_seen`）：用于变化事件去抖
pub fn topology_equal(a: &[DisplayInfo], b: &[DisplayInfo]) -> bool {
    a.len() == b.len()
        && a.iter().zip(b.iter()).all(|(x, y)| {
            x.id == y.id
                && x.primary == y.primary
                && x.bounds == y.bounds
                && x.work_area == y.work_area
                && x.dpi == y.dpi
        })
}

/// 全部显示器边界的并集（虚拟桌面范围）
pub fn virtual_bounds(displays: &[DisplayInfo]) -> Option<RectPx> {
    let mut iter = displays.iter().filter(|d| d.bounds.is_valid());
    let first = iter.next()?;
    let mut left = first.bounds.x;
    let mut top = first.bounds.y;
    let mut right = first.bounds.right();
    let mut bottom = first.bounds.bottom();
    for d in iter {
        left = left.min(d.bounds.x);
        top = top.min(d.bounds.y);
        right = right.max(d.bounds.right());
        bottom = bottom.max(d.bounds.bottom());
    }
    Some(RectPx {
        x: left,
        y: top,
        width: right.saturating_sub(left),
        height: bottom.saturating_sub(top),
    })
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

/// 展示名：去掉 `\\.\` 前缀；空设备名按序号生成
fn friendly_name(device_name: &str, index: usize) -> String {
    let stripped = device_name
        .trim()
        .trim_start_matches('\\')
        .trim_start_matches('.');
    let stripped = stripped.trim_start_matches('\\');
    if stripped.is_empty() {
        format!("显示器 {}", index + 1)
    } else {
        stripped.to_string()
    }
}

/// 分配稳定标识、去重、补主屏、按主屏优先排序
fn normalize(raw: Vec<RawMonitor>) -> Vec<DisplayInfo> {
    let mut used = HashSet::new();
    let mut primary_seen = false;
    let mut out = Vec::with_capacity(raw.len());
    for (index, r) in raw.into_iter().enumerate() {
        let id = unique_id(
            stable_display_id(&r.device_name, index, r.bounds),
            &mut used,
        );
        let primary = r.primary && !primary_seen;
        if primary {
            primary_seen = true;
        }
        out.push(DisplayInfo {
            id,
            name: friendly_name(&r.device_name, index),
            device_name: r.device_name,
            primary,
            bounds: r.bounds,
            work_area: r.work_area,
            dpi: r.dpi,
            scale_factor: scale_from_dpi(r.dpi),
            last_seen: now_millis(),
        });
    }
    // 系统未标记主屏（异常/虚拟适配器）时，取第一台兜底
    if let Some(first) = out.first_mut().filter(|_| !primary_seen) {
        first.primary = true;
    }
    out.sort_by(|a, b| {
        b.primary
            .cmp(&a.primary)
            .then(a.bounds.x.cmp(&b.bounds.x))
            .then(a.bounds.y.cmp(&b.bounds.y))
            .then(a.id.cmp(&b.id))
    });
    out
}

unsafe extern "system" fn enum_monitor_cb(
    hmon: HMONITOR,
    _hdc: HDC,
    _rect: *mut RECT,
    data: LPARAM,
) -> BOOL {
    let raw = &mut *(data.0 as *mut Vec<RawMonitor>);
    let mut mi = MONITORINFOEXW::default();
    mi.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
    if !GetMonitorInfoW(hmon, &mut mi as *mut MONITORINFOEXW as *mut MONITORINFO).as_bool() {
        // 单台查询失败不阻塞其余显示器
        return TRUE;
    }
    let mut dpi = 96u32;
    let mut dpi_y = 96u32;
    let _ = GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi, &mut dpi_y);
    let len = mi
        .szDevice
        .iter()
        .position(|c| *c == 0)
        .unwrap_or(mi.szDevice.len());
    raw.push(RawMonitor {
        device_name: String::from_utf16_lossy(&mi.szDevice[..len]),
        bounds: RectPx::from_rect(&mi.monitorInfo.rcMonitor),
        work_area: RectPx::from_rect(&mi.monitorInfo.rcWork),
        primary: mi.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0,
        dpi,
    });
    TRUE
}

/// 枚举当前全部显示器；失败返回空表
pub fn enumerate() -> Vec<DisplayInfo> {
    let mut raw: Vec<RawMonitor> = Vec::new();
    let ok = unsafe {
        EnumDisplayMonitors(
            None,
            None,
            Some(enum_monitor_cb),
            LPARAM(&mut raw as *mut _ as isize),
        )
    };
    if !ok.as_bool() {
        log::warn!("EnumDisplayMonitors failed");
        return Vec::new();
    }
    normalize(raw)
}

static REGISTRY: OnceLock<Mutex<Vec<DisplayInfo>>> = OnceLock::new();

fn registry_cell() -> &'static Mutex<Vec<DisplayInfo>> {
    REGISTRY.get_or_init(|| Mutex::new(Vec::new()))
}

fn registry_lock() -> std::sync::MutexGuard<'static, Vec<DisplayInfo>> {
    registry_cell().lock().unwrap_or_else(|e| e.into_inner())
}

/// 只读当前缓存（不触发重新枚举）
pub fn cached() -> Vec<DisplayInfo> {
    registry_lock().clone()
}

/// 重新枚举并刷新注册表缓存
pub fn refresh() -> Vec<DisplayInfo> {
    let list = enumerate();
    if list.is_empty() {
        log::warn!("display registry: enumeration returned no monitors");
    } else {
        for d in &list {
            let ins = d.work_area_insets();
            log::info!(
                "display {} name='{}' primary={} bounds=({},{} {}x{}) work=({},{} {}x{}) \
                 dpi={} scale={} insets=({},{},{},{})",
                d.id,
                d.name,
                d.primary,
                d.bounds.x,
                d.bounds.y,
                d.bounds.width,
                d.bounds.height,
                d.work_area.x,
                d.work_area.y,
                d.work_area.width,
                d.work_area.height,
                d.dpi,
                d.scale_factor,
                ins.left,
                ins.top,
                ins.right,
                ins.bottom
            );
        }
    }
    *registry_lock() = list.clone();
    list
}

fn snapshot_of(list: Vec<DisplayInfo>) -> DisplaySnapshot {
    let primary_id = list.iter().find(|d| d.primary).map(|d| d.id.clone());
    let virtual_bounds = virtual_bounds(&list);
    DisplaySnapshot {
        displays: list,
        primary_id,
        virtual_bounds,
    }
}

/// 注册表快照；缓存为空时先枚举一次
pub fn snapshot() -> DisplaySnapshot {
    let list = {
        let guard = registry_lock();
        if guard.is_empty() {
            None
        } else {
            Some(guard.clone())
        }
    };
    let list = match list {
        Some(list) => list,
        None => refresh(),
    };
    snapshot_of(list)
}

/// 主屏显示器（无主屏标记时取第一台）
pub fn primary_display() -> Option<DisplayInfo> {
    let snap = snapshot();
    snap.displays
        .iter()
        .find(|d| d.primary)
        .or_else(|| snap.displays.first())
        .cloned()
}

/// 主屏整屏边界（物理像素）
pub fn primary_bounds_physical() -> Option<RectPx> {
    primary_display().map(|d| d.bounds)
}

/// 主屏工作区（物理像素，已扣除任务栏）
pub fn primary_work_area_physical() -> Option<RectPx> {
    primary_display().map(|d| {
        if d.work_area.is_valid() {
            d.work_area
        } else {
            d.bounds
        }
    })
}

/// 刷新并广播显示器变化（手动刷新：总是广播）
pub fn refresh_and_emit(app: &tauri::AppHandle) {
    let list = refresh();
    emit_snapshot(app, &snapshot_of(list));
}

/// 拓扑变化时刷新并广播；无变化返回 false（避免 WM_SETTINGCHANGE 高频广播）
pub fn refresh_if_changed(app: &tauri::AppHandle) -> bool {
    let before = cached();
    let after = refresh();
    if topology_equal(&before, &after) {
        return false;
    }
    emit_snapshot(app, &snapshot_of(after));
    true
}

fn emit_snapshot(app: &tauri::AppHandle, snap: &DisplaySnapshot) {
    use tauri::Emitter;
    if let Err(e) = app.emit(crate::events::DISPLAY_CHANGED, snap) {
        log::warn!("emit display-changed failed: {e}");
    } else {
        log::info!(
            "display-changed emitted: {} monitor(s), primary={:?}",
            snap.displays.len(),
            snap.primary_id
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(device: &str, x: i32, y: i32, w: i32, h: i32, primary: bool, dpi: u32) -> RawMonitor {
        let bounds = RectPx {
            x,
            y,
            width: w,
            height: h,
        };
        RawMonitor {
            device_name: device.into(),
            bounds,
            work_area: bounds,
            primary,
            dpi,
        }
    }

    #[test]
    fn stable_id_prefers_device_name_across_geometry_changes() {
        let a = stable_display_id(
            "\\\\.\\DISPLAY1",
            0,
            RectPx {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
        );
        let b = stable_display_id(
            "\\\\.\\DISPLAY1",
            1,
            RectPx {
                x: 1920,
                y: 0,
                width: 2560,
                height: 1440,
            },
        );
        assert_eq!(a, "disp-display1");
        assert_eq!(a, b, "设备名存在时标识不应随分辨率/位置变化");
    }

    #[test]
    fn stable_id_falls_back_to_geometry_and_dedupes() {
        let rect = RectPx {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1080,
        };
        assert_eq!(stable_display_id("", 0, rect), "geo-0-1920x1080--1920_0");

        let mut used = HashSet::new();
        let base = stable_display_id("", 0, rect);
        assert_eq!(unique_id(base.clone(), &mut used), base);
        assert_eq!(
            unique_id(base.clone(), &mut used),
            format!("{base}-2"),
            "重复标识必须追加序号"
        );
        assert_eq!(unique_id(base.clone(), &mut used), format!("{base}-3"));
    }

    #[test]
    fn scale_from_dpi_handles_common_and_invalid_values() {
        assert_eq!(scale_from_dpi(96), 1.0);
        assert_eq!(scale_from_dpi(120), 1.25);
        assert_eq!(scale_from_dpi(144), 1.5);
        assert_eq!(scale_from_dpi(168), 1.75);
        assert_eq!(scale_from_dpi(0), 1.0);
        assert_eq!(scale_from_dpi(10_000), 1.0);
    }

    #[test]
    fn normalize_assigns_single_primary_and_sorts_primary_first() {
        let list = normalize(vec![
            raw("\\\\.\\DISPLAY2", 1920, 0, 1920, 1080, false, 144),
            raw("\\\\.\\DISPLAY1", 0, 0, 1920, 1080, false, 96),
        ]);
        assert_eq!(list.len(), 2);
        // 系统未标主屏时第一台兜底，且主屏排最前
        assert!(list[0].primary);
        assert!(!list[1].primary);
        assert_eq!(list[0].id, "disp-display2");
        assert_eq!(list[0].scale_factor, 1.5);
    }

    #[test]
    fn topology_equal_ignores_last_seen_but_detects_changes() {
        let mut a = normalize(vec![raw("\\\\.\\DISPLAY1", 0, 0, 1920, 1080, true, 96)]);
        let mut b = a.clone();
        b[0].last_seen += 5_000;
        assert!(topology_equal(&a, &b));

        b[0].bounds.width = 2560;
        assert!(!topology_equal(&a, &b), "分辨率变化必须判定为拓扑变化");

        let mut c = a.clone();
        c[0].work_area.height -= 48;
        assert!(!topology_equal(&a, &c), "任务栏变化必须判定为拓扑变化");

        a[0].dpi = 120;
        assert!(!topology_equal(&a, &b), "DPI 变化必须判定为拓扑变化");
    }

    #[test]
    fn virtual_bounds_unions_negative_positions() {
        let list = normalize(vec![
            raw("\\\\.\\DISPLAY1", 0, 0, 2560, 1440, true, 120),
            raw("\\\\.\\DISPLAY2", -1920, 0, 1920, 1080, false, 96),
            raw("\\\\.\\DISPLAY3", 2560, 200, 1080, 1920, false, 96),
        ]);
        let vb = virtual_bounds(&list).expect("并集不应为空");
        assert_eq!(
            vb,
            RectPx {
                x: -1920,
                y: 0,
                width: 5560,
                height: 2120
            }
        );
        assert!(virtual_bounds(&[]).is_none());
    }

    #[test]
    fn work_area_insets_detect_taskbar_edges() {
        let bounds = RectPx {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let display = DisplayInfo {
            id: "disp-display1".into(),
            device_name: "\\\\.\\DISPLAY1".into(),
            name: "DISPLAY1".into(),
            primary: true,
            bounds,
            work_area: RectPx {
                x: 0,
                y: 0,
                width: 1920,
                height: 1032,
            },
            dpi: 96,
            scale_factor: 1.0,
            last_seen: 0,
        };
        let ins = display.work_area_insets();
        assert_eq!((ins.left, ins.top, ins.right, ins.bottom), (0, 0, 0, 48));

        let left_taskbar = DisplayInfo {
            work_area: RectPx {
                x: 48,
                y: 0,
                width: 1872,
                height: 1080,
            },
            ..display
        };
        let ins = left_taskbar.work_area_insets();
        assert_eq!((ins.left, ins.top, ins.right, ins.bottom), (48, 0, 0, 0));
    }

    #[test]
    fn logical_work_area_scales_by_dpi() {
        let display = DisplayInfo {
            id: "disp-display1".into(),
            device_name: "\\\\.\\DISPLAY1".into(),
            name: "DISPLAY1".into(),
            primary: true,
            bounds: RectPx {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
            work_area: RectPx {
                x: 0,
                y: 0,
                width: 1920,
                height: 1032,
            },
            dpi: 120,
            scale_factor: 1.25,
            last_seen: 0,
        };
        let (x, y, w, h) = display.logical_work_area();
        assert_eq!((x, y), (0.0, 0.0));
        assert_eq!((w, h), (1536.0, 825.6));
    }

    /// 真实显示器枚举冒烟（不进 CI；手动执行验证 Win32 路径）：
    /// `cargo test --lib display::tests::enumerate_runtime_smoke -- --ignored --nocapture`
    #[test]
    #[ignore = "需要真实显示器环境，手动执行"]
    fn enumerate_runtime_smoke() {
        let list = enumerate();
        assert!(!list.is_empty(), "至少应枚举到一台显示器");
        assert_eq!(
            list.iter().filter(|d| d.primary).count(),
            1,
            "必须有且仅有一台主屏"
        );
        for d in &list {
            assert!(d.bounds.is_valid(), "显示器边界非法: {d:?}");
            assert!(d.work_area.is_valid(), "工作区非法: {d:?}");
            assert!((0.5..=5.0).contains(&d.scale_factor), "缩放因子越界: {d:?}");
            println!(
                "runtime display: id={} name={} primary={} bounds={:?} work={:?} dpi={} scale={} insets={:?}",
                d.id,
                d.name,
                d.primary,
                d.bounds,
                d.work_area,
                d.dpi,
                d.scale_factor,
                d.work_area_insets()
            );
        }
        println!("virtual bounds: {:?}", virtual_bounds(&list));
    }
}
