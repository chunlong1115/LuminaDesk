//! 启动自愈与壁纸重绘的集成测试。
//!
//! 通过注入假后端走完整的「读取当前壁纸 → 清理脏数据 → 重设」流程，
//! 并用计数器验证启动自愈的执行顺序与结果传递。
//! 不调用真实 Win32 接口，避免测试改写用户桌面壁纸。

use std::cell::{Cell, RefCell};
use std::time::Duration;

use luminadesk_lib::utils::wallpaper::{
    redraw_with, startup_self_heal, WallpaperBackend, STARTUP_HEAL_DELAY, WALLPAPER_BUF_LEN,
};

/// 假后端：模拟系统返回的壁纸缓冲，并记录重设时收到的参数
struct FakeBackend {
    path: Vec<u16>,
    read_ok: bool,
    apply_ok: bool,
    read_len: Cell<usize>,
    applied: RefCell<Vec<Option<Vec<u16>>>>,
}

impl FakeBackend {
    fn with_path(path: Vec<u16>) -> Self {
        Self {
            path,
            read_ok: true,
            apply_ok: true,
            read_len: Cell::new(0),
            applied: RefCell::new(Vec::new()),
        }
    }

    fn applied_paths(&self) -> Vec<Option<Vec<u16>>> {
        self.applied.borrow().clone()
    }
}

impl WallpaperBackend for FakeBackend {
    fn read_path(&self, buf: &mut [u16]) -> bool {
        if !self.read_ok {
            return false;
        }
        self.read_len.set(buf.len());
        let n = self.path.len().min(buf.len());
        buf[..n].copy_from_slice(&self.path[..n]);
        true
    }

    fn apply(&self, path: Option<&[u16]>) -> bool {
        self.applied.borrow_mut().push(path.map(|p| p.to_vec()));
        self.apply_ok
    }
}

/// 生成 UTF-16 路径 + NUL 结尾（模拟系统写入缓冲区的结果）
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[test]
fn redraw_uses_current_wallpaper_path() {
    let path = wide("C:\\Pictures\\lumina.jpg");
    let backend = FakeBackend::with_path(path.clone());

    assert!(redraw_with(&backend));
    // 读取缓冲区使用约定长度，重设参数为原始路径（含 NUL）
    assert_eq!(backend.read_len.get(), WALLPAPER_BUF_LEN);
    assert_eq!(backend.applied_paths(), vec![Some(path)]);
}

#[test]
fn redraw_passes_none_for_solid_color() {
    // 纯色壁纸：系统只回写 NUL，其余为 0
    let backend = FakeBackend::with_path(vec![0; 16]);

    assert!(redraw_with(&backend));
    assert_eq!(backend.applied_paths(), vec![None]);
}

#[test]
fn redraw_skips_apply_when_read_fails() {
    let mut backend = FakeBackend::with_path(wide("C:\\a.bmp"));
    backend.read_ok = false;

    assert!(!redraw_with(&backend));
    assert!(backend.applied_paths().is_empty());
}

#[test]
fn redraw_reports_apply_failure() {
    let mut backend = FakeBackend::with_path(wide("C:\\a.bmp"));
    backend.apply_ok = false;

    assert!(!redraw_with(&backend));
    assert_eq!(backend.applied_paths().len(), 1);
}

#[test]
fn redraw_sanitizes_dirty_buffer_end_to_end() {
    // 模拟 NUL 之后残留脏数据：重设参数必须截断干净
    let mut raw = wide("D:\\wall.bmp");
    raw.extend([0x0041, 0x0042, 0x0043]);
    let backend = FakeBackend::with_path(raw);

    assert!(redraw_with(&backend));
    assert_eq!(backend.applied_paths(), vec![Some(wide("D:\\wall.bmp"))]);
}

#[test]
fn redraw_truncates_overlong_path_without_nul() {
    // 极端情况：路径填满整个缓冲区且没有 NUL，尾部截断后仍须补 NUL
    let raw: Vec<u16> = "L".repeat(WALLPAPER_BUF_LEN + 64).encode_utf16().collect();
    let backend = FakeBackend::with_path(raw.clone());

    assert!(redraw_with(&backend));
    let applied = backend.applied_paths();
    assert_eq!(applied.len(), 1);
    let arg = applied[0].as_ref().expect("长路径仍应发起重设");
    assert_eq!(arg.len(), WALLPAPER_BUF_LEN + 1);
    assert_eq!(*arg.last().unwrap(), 0);
    assert_eq!(&arg[..WALLPAPER_BUF_LEN], &raw[..WALLPAPER_BUF_LEN]);
}

#[test]
fn redraw_accepts_path_ending_at_buffer_boundary() {
    // NUL 正好落在缓冲区最后一格：完整路径不应被误截断
    let mut raw: Vec<u16> = vec![b'P' as u16; WALLPAPER_BUF_LEN - 1];
    raw.push(0);
    let backend = FakeBackend::with_path(raw.clone());

    assert!(redraw_with(&backend));
    assert_eq!(backend.applied_paths(), vec![Some(raw)]);
}

#[test]
fn startup_self_heal_sleeps_then_redraws() {
    let log = RefCell::new(Vec::<String>::new());

    let healed = startup_self_heal(
        STARTUP_HEAL_DELAY,
        |d| log.borrow_mut().push(format!("sleep:{d:?}")),
        || {
            log.borrow_mut().push("redraw".into());
            true
        },
    );

    assert!(healed);
    // 顺序固定：先等待首帧，再重绘壁纸
    assert_eq!(
        *log.borrow(),
        vec![
            format!("sleep:{STARTUP_HEAL_DELAY:?}"),
            "redraw".to_string()
        ]
    );
}

#[test]
fn startup_self_heal_reports_redraw_failure() {
    // 重绘失败如实返回 false，由调用方记录告警；不重试、不中断启动
    let redrawn = Cell::new(0);
    let healed = startup_self_heal(
        Duration::from_millis(1),
        |_| {},
        || {
            redrawn.set(redrawn.get() + 1);
            false
        },
    );

    assert!(!healed);
    assert_eq!(redrawn.get(), 1);
}

#[test]
fn startup_self_heal_drives_redraw_pipeline() {
    // 与生产一致：启动自愈的 redraw 回调就是 redraw_with 全流程
    let path = wide("F:\\startup.bmp");
    let backend = FakeBackend::with_path(path.clone());

    let healed = startup_self_heal(STARTUP_HEAL_DELAY, |_| {}, || redraw_with(&backend));

    assert!(healed);
    assert_eq!(backend.read_len.get(), WALLPAPER_BUF_LEN);
    assert_eq!(backend.applied_paths(), vec![Some(path)]);
}

#[test]
fn startup_self_heal_forwards_custom_delay() {
    // 延时由调用方传入，函数内部不得写死
    let observed = Cell::new(None);
    let healed = startup_self_heal(
        Duration::from_millis(42),
        |d| observed.set(Some(d)),
        || true,
    );

    assert!(healed);
    assert_eq!(observed.get(), Some(Duration::from_millis(42)));
}

#[test]
fn startup_heal_delay_is_short_but_visible() {
    // 延时既不能为零（首帧还没画完），也不能过长拖慢启动
    assert!(STARTUP_HEAL_DELAY >= Duration::from_millis(300));
    assert!(STARTUP_HEAL_DELAY <= Duration::from_millis(2000));
}
