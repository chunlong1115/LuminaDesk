//! 小组件层点击穿透（WM_NCHITTEST）纯逻辑与共享数据。
//! 前端按窗口上报可点击矩形区（物理像素、客户区坐标），Rust 侧按窗口 label
//! 共享列表供各自窗口过程命中判定：非组件区返回 HTTRANSPARENT 透传给下层窗口
//! （桌面图标），组件区正常接收。
//!
//! 按 label 隔离是新增 `chrome-0` 浮层的前置：两个浮层窗口各有自己的命中区与
//! 拖动锁，互不覆盖。窗口子类化在 widgets_layer / chrome_window（Win32 密集，
//! 与 host/attach 同约定不做单测）。

use std::collections::{HashMap, HashSet};
use std::sync::{OnceLock, RwLock};

/// 可点击矩形区（物理像素，客户区坐标）
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct HitRegion {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl HitRegion {
    /// 点命中判定：左/上边界含，右/下边界不含
    pub fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.w && y < self.y + self.h
    }
}

/// 各窗口可点击区（WM_NCHITTEST 高频读、前端布局变更低频写 → RwLock）。
/// HashMap 非 const 构造，故用 OnceLock 惰性初始化。
static REGIONS: OnceLock<RwLock<HashMap<String, Vec<HitRegion>>>> = OnceLock::new();

/// 各窗口拖动/缩放命中锁：置位期间该窗口整窗按客户区处理（不返回 HTTRANSPARENT），
/// 指针越出组件矩形（拖到桌面空白处）仍由该浮层窗口接收鼠标，拖动不中断。
/// 前端 pointerdown 置位、pointerup/cancel/失焦复位。
static HIT_LOCKS: OnceLock<RwLock<HashSet<String>>> = OnceLock::new();

fn regions_map() -> &'static RwLock<HashMap<String, Vec<HitRegion>>> {
    REGIONS.get_or_init(|| RwLock::new(HashMap::new()))
}

fn locks() -> &'static RwLock<HashSet<String>> {
    HIT_LOCKS.get_or_init(|| RwLock::new(HashSet::new()))
}

/// 设置拖动命中锁（指定窗口的前端拖动/缩放开始/结束时调用）
pub fn set_hit_locked(label: &str, locked: bool) {
    let mut set = locks().write().unwrap();
    if locked {
        set.insert(label.to_string());
    } else {
        set.remove(label);
    }
}

/// 指定窗口当前是否处于拖动命中锁（窗口过程 WM_NCHITTEST 读取）
pub fn hit_locked(label: &str) -> bool {
    locks().read().unwrap().contains(label)
}

/// 指定窗口前端上报最新可点击区（整体替换）
pub fn set_regions(label: &str, regions: Vec<HitRegion>) {
    regions_map()
        .write()
        .unwrap()
        .insert(label.to_string(), regions);
}

/// 指定窗口当前可点击区快照（窗口过程命中判定用）
pub fn regions_snapshot(label: &str) -> Vec<HitRegion> {
    regions_map()
        .read()
        .unwrap()
        .get(label)
        .cloned()
        .unwrap_or_default()
}

/// 命中判定纯函数：点（客户区坐标）是否落在任一可点击区
pub fn hit_at(regions: &[HitRegion], x: i32, y: i32) -> bool {
    regions.iter().any(|r| r.contains(x, y))
}

/// WM_NCHITTEST lParam 拆包：屏幕坐标按 16 位有符号分量解析。
/// 多显示器负坐标必须符号扩展（否则左侧/上方副屏的判定全错）。
pub fn unpack_lparam(lparam: isize) -> (i32, i32) {
    let x = (lparam as u16) as i16 as i32;
    let y = ((lparam >> 16) as u16) as i16 as i32;
    (x, y)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(x: i32, y: i32, w: i32, h: i32) -> HitRegion {
        HitRegion { x, y, w, h }
    }

    #[test]
    fn contains_boundaries() {
        let region = r(10, 20, 30, 40);
        assert!(region.contains(10, 20)); // 左/上边界含
        assert!(region.contains(39, 59)); // 右/下边界前一点
        assert!(!region.contains(40, 60)); // 右/下边界不含
        assert!(!region.contains(9, 20));
        assert!(!region.contains(10, 19));
    }

    #[test]
    fn hit_at_multiple_regions() {
        let regions = vec![r(0, 0, 10, 10), r(100, 100, 50, 50)];
        assert!(hit_at(&regions, 5, 5));
        assert!(hit_at(&regions, 149, 149));
        assert!(!hit_at(&regions, 50, 50));
        assert!(!hit_at(&[], 0, 0)); // 空列表全穿透
    }

    #[test]
    fn unpack_lparam_positive_and_negative() {
        assert_eq!(unpack_lparam(0x000A_0014), (20, 10));
        // y = -10（左侧/上方副屏负坐标），符号扩展还原
        assert_eq!(unpack_lparam(((-10i32) << 16) as isize + 5), (5, -10));
    }

    #[test]
    fn regions_set_and_snapshot_per_label() {
        // 每个用例使用独立 label：测试并行执行，共享全局表不能互相干扰
        set_regions("t-regions-a", vec![r(1, 2, 3, 4)]);
        assert_eq!(regions_snapshot("t-regions-a"), vec![r(1, 2, 3, 4)]);
        // 未上报过的窗口返回空列表（全穿透），不串用其它窗口的区域
        assert!(regions_snapshot("t-regions-b").is_empty());
        set_regions("t-regions-a", vec![]);
        assert!(regions_snapshot("t-regions-a").is_empty());
    }

    #[test]
    fn two_windows_regions_are_isolated() {
        set_regions("t-iso-a", vec![r(0, 0, 100, 100)]);
        set_regions("t-iso-b", vec![r(0, 0, 1920, 40)]);

        // 各自读到自己的区域，互不覆盖
        assert_eq!(regions_snapshot("t-iso-a"), vec![r(0, 0, 100, 100)]);
        assert_eq!(regions_snapshot("t-iso-b"), vec![r(0, 0, 1920, 40)]);

        // 更新一个窗口不影响另一个
        set_regions("t-iso-b", vec![r(0, 1040, 1920, 40)]);
        assert_eq!(regions_snapshot("t-iso-a"), vec![r(0, 0, 100, 100)]);
        assert_eq!(regions_snapshot("t-iso-b"), vec![r(0, 1040, 1920, 40)]);

        set_regions("t-iso-a", vec![]);
        set_regions("t-iso-b", vec![]);
    }

    #[test]
    fn hit_lock_toggle_per_label() {
        set_hit_locked("t-lock-a", true);
        assert!(hit_locked("t-lock-a"));
        // 命中锁不跨窗口：另一窗口仍按精确区域穿透
        assert!(!hit_locked("t-lock-b"));

        set_hit_locked("t-lock-b", true);
        set_hit_locked("t-lock-a", false);
        assert!(!hit_locked("t-lock-a"));
        assert!(hit_locked("t-lock-b"));

        set_hit_locked("t-lock-b", false);
        assert!(!hit_locked("t-lock-b"));
    }
}
