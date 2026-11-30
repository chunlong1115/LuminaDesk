//! 壁纸层自愈：重设当前壁纸，强制 Explorer 重绘 WorkerW 壁纸层。
//!
//! 容器窗口直接画在 WorkerW 壁纸上，进程异常退出（崩溃/强杀）时最后一帧
//! 会烧进壁纸，桌面上看起来像多了一个删不掉的图标或窗口。正常退出走
//! `RunEvent::Exit` 重绘，异常退出留下的残影只能由**下次启动**挂载成功后
//! 再重绘一次来清除——这就是本模块的自愈职责。
//!
//! Win32 调用通过 [`WallpaperBackend`] 抽象，集成测试可注入假后端验证
//! 「读取 → 清理脏数据 → 重设」流程，不会触碰真实桌面壁纸。

use std::time::Duration;

/// 壁纸缓冲区长度：MAX_PATH(260) 足够，留足余量
pub const WALLPAPER_BUF_LEN: usize = 512;

/// 启动自愈延时：等容器首帧落定后再重绘，避免刚画好即被覆盖
pub const STARTUP_HEAL_DELAY: Duration = Duration::from_millis(800);

/// 壁纸系统后端：读当前壁纸 / 重设壁纸。
pub trait WallpaperBackend {
    /// 读取当前壁纸路径到 buf；成功返回 true
    fn read_path(&self, buf: &mut [u16]) -> bool;
    /// 重设壁纸；`None` 表示纯色背景（传 NULL）；成功返回 true
    fn apply(&self, path: Option<&[u16]>) -> bool;
}

/// 从 `SPI_GETDESKWALLPAPER` 的 UTF-16 缓冲区提取可传给 `SPI_SETDESKWALLPAPER` 的参数。
///
/// - `Some(带 NUL 结尾的宽字符串)`：存在壁纸文件，重设该路径
/// - `None`：纯色壁纸（空路径），调用方应传 `NULL` 让系统重绘背景色
///
/// 缓冲区可能整段为 0、缺少 NUL 终止、或 NUL 之后残留脏数据，
/// 这里统一截断到第一个 NUL；没有 NUL 时按整段有效内容处理。
pub fn wallpaper_path_arg(buf: &[u16]) -> Option<Vec<u16>> {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    if len == 0 {
        return None;
    }
    let mut out = buf[..len].to_vec();
    // SPI_SETDESKWALLPAPER 要求 NUL 结尾
    out.push(0);
    Some(out)
}

/// 壁纸重绘核心流程：读取当前路径 → 清理脏数据 → 重设。
/// 读取失败时不重设，返回 false；返回值为重设调用是否成功。
pub fn redraw_with(backend: &dyn WallpaperBackend) -> bool {
    let mut buf = [0u16; WALLPAPER_BUF_LEN];
    if !backend.read_path(&mut buf) {
        return false;
    }
    let arg = wallpaper_path_arg(&buf);
    backend.apply(arg.as_deref())
}

/// 真实的 Win32 壁纸后端
struct SystemWallpaper;

impl WallpaperBackend for SystemWallpaper {
    fn read_path(&self, buf: &mut [u16]) -> bool {
        use windows::Win32::UI::WindowsAndMessaging::{
            SystemParametersInfoW, SPIF_UPDATEINIFILE, SPI_GETDESKWALLPAPER,
        };
        unsafe {
            SystemParametersInfoW(
                SPI_GETDESKWALLPAPER,
                buf.len() as u32,
                Some(buf.as_mut_ptr() as *mut core::ffi::c_void),
                SPIF_UPDATEINIFILE,
            )
            .is_ok()
        }
    }

    fn apply(&self, path: Option<&[u16]>) -> bool {
        use windows::Win32::UI::WindowsAndMessaging::{
            SystemParametersInfoW, SPIF_SENDCHANGE, SPIF_UPDATEINIFILE, SPI_SETDESKWALLPAPER,
        };
        // 纯色壁纸时传 NULL，让系统按背景色重绘
        let ptr = path.map(|w| w.as_ptr() as *mut core::ffi::c_void);
        unsafe {
            SystemParametersInfoW(
                SPI_SETDESKWALLPAPER,
                0,
                ptr,
                SPIF_UPDATEINIFILE | SPIF_SENDCHANGE,
            )
            .is_ok()
        }
    }
}

/// 重新应用当前壁纸，强制 Explorer 重绘壁纸层。
/// 启动自愈与退出清理共用；查询失败时静默跳过（不打断启动流程）。
pub fn refresh_wallpaper() -> bool {
    redraw_with(&SystemWallpaper)
}

/// 启动自愈：等待容器首帧落定后重绘壁纸。
///
/// 与桌面层挂载结果无关——上次异常退出的残帧必须清除，挂载失败时残帧反而更显眼。
/// `sleep` / `redraw` 注入便于集成测试验证顺序；返回重绘是否成功。
pub fn startup_self_heal(
    delay: Duration,
    mut sleep: impl FnMut(Duration),
    mut redraw: impl FnMut() -> bool,
) -> bool {
    sleep(delay);
    redraw()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 生成 UTF-16 路径 + NUL 结尾（模拟系统写入缓冲区的结果）
    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    #[test]
    fn normal_path_keeps_nul_terminator() {
        let buf = wide("C:\\Wallpapers\\lumina.jpg");
        let arg = wallpaper_path_arg(&buf).expect("应识别出壁纸路径");
        assert_eq!(arg, buf);
        assert_eq!(*arg.last().unwrap(), 0);
    }

    #[test]
    fn empty_buffer_means_solid_color() {
        assert_eq!(wallpaper_path_arg(&[]), None);
    }

    #[test]
    fn zeroed_buffer_means_solid_color() {
        // 纯色壁纸：系统只回写 NUL，其余保持 0
        assert_eq!(wallpaper_path_arg(&[0u16; 32]), None);
    }

    #[test]
    fn missing_nul_uses_whole_buffer() {
        let buf: Vec<u16> = "D:\\pic.png".encode_utf16().collect();
        let arg = wallpaper_path_arg(&buf).expect("无 NUL 时按整段处理");
        assert_eq!(arg.len(), buf.len() + 1);
        assert_eq!(*arg.last().unwrap(), 0);
    }

    #[test]
    fn truncates_dirty_bytes_after_nul() {
        let mut buf = wide("E:\\a.bmp");
        // 模拟缓冲区残留脏数据
        buf.extend([0x0041, 0x0042, 0x0043]);
        let arg = wallpaper_path_arg(&buf).expect("应在第一个 NUL 处截断");
        assert_eq!(arg, wide("E:\\a.bmp"));
    }

    #[test]
    fn leading_nul_ignores_trailing_garbage() {
        let buf = [0u16, 0x0041, 0x0042];
        assert_eq!(wallpaper_path_arg(&buf), None);
    }

    #[test]
    fn unicode_path_roundtrip() {
        let buf = wide("C:\\壁纸\\深色森林.png");
        let arg = wallpaper_path_arg(&buf).expect("中文路径应完整保留");
        assert_eq!(arg, buf);
    }

    #[test]
    fn single_char_path_is_valid() {
        let arg = wallpaper_path_arg(&wide("C")).expect("单字符路径有效");
        assert_eq!(arg, vec![b'C' as u16, 0]);
    }
}
