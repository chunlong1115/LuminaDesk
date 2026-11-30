//! 开机自启：写入 HKCU\Software\Microsoft\Windows\CurrentVersion\Run。
//!
//! 仅当前用户生效，无需管理员权限；值固定为带引号的 exe 全路径，
//! 避免安装目录含空格时被系统按参数拆分。关闭自启时删除该值。

use std::path::Path;

use windows::core::PCWSTR;
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyW, RegDeleteValueW, RegGetValueW, RegOpenKeyExW, RegSetValueExW, HKEY,
    HKEY_CURRENT_USER, KEY_WRITE, REG_SZ, RRF_RT_REG_SZ,
};

/// Run 键路径
pub const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
/// 自启项名称
pub const VALUE_NAME: &str = "LuminaDesk";

/// 注册表 Run 值：exe 路径加双引号
pub fn run_value(exe: &Path) -> String {
    format!("\"{}\"", exe.display())
}

/// 已存值是否对应当前 exe（Windows 路径大小写不敏感，忽略首尾空白）
pub fn matches(existing: &str, exe: &Path) -> bool {
    existing.trim().eq_ignore_ascii_case(&run_value(exe))
}

fn current_exe() -> Result<std::path::PathBuf, String> {
    std::env::current_exe().map_err(|e| e.to_string())
}

/// UTF-16 + NUL 终止
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 当前是否已按本 exe 路径开启自启
pub fn is_enabled() -> bool {
    let Ok(exe) = current_exe() else {
        return false;
    };
    read_value().is_some_and(|v| matches(&v, &exe))
}

/// 开启/关闭自启，返回最终状态
pub fn set(enabled: bool) -> Result<bool, String> {
    if enabled {
        let exe = current_exe()?;
        write_value(&run_value(&exe))?;
    } else {
        delete_value()?;
    }
    Ok(enabled)
}

fn read_value() -> Option<String> {
    let key = wide(RUN_KEY);
    let name = wide(VALUE_NAME);
    let mut buf = [0u16; 1024];
    let mut size = (buf.len() * 2) as u32;
    let err = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            PCWSTR(key.as_ptr()),
            PCWSTR(name.as_ptr()),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr() as *mut core::ffi::c_void),
            Some(&mut size),
        )
    };
    if err != ERROR_SUCCESS {
        return None;
    }
    let chars = (size as usize / 2).min(buf.len());
    let end = buf[..chars].iter().position(|&c| c == 0).unwrap_or(chars);
    Some(String::from_utf16_lossy(&buf[..end]))
}

fn write_value(value: &str) -> Result<(), String> {
    unsafe {
        let key = wide(RUN_KEY);
        let mut hkey = HKEY::default();
        // Run 键始终存在；RegCreateKeyW 兼作缺键兜底（无需 Security feature）
        let err = RegCreateKeyW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), &mut hkey);
        if err != ERROR_SUCCESS {
            return Err(format!("打开 Run 键失败: {}", err.0));
        }
        let name = wide(VALUE_NAME);
        let data = wide(value);
        // REG_SZ 的字节视图：UTF-16 小端序列
        let bytes = std::slice::from_raw_parts(data.as_ptr() as *const u8, data.len() * 2);
        let err = RegSetValueExW(hkey, PCWSTR(name.as_ptr()), None, REG_SZ, Some(bytes));
        let _ = RegCloseKey(hkey);
        if err != ERROR_SUCCESS {
            return Err(format!("写入自启项失败: {}", err.0));
        }
    }
    Ok(())
}

fn delete_value() -> Result<(), String> {
    unsafe {
        let key = wide(RUN_KEY);
        let mut hkey = HKEY::default();
        let err = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(key.as_ptr()),
            None,
            KEY_WRITE,
            &mut hkey,
        );
        if err != ERROR_SUCCESS {
            // 键不存在 ⇒ 本来就没有自启项
            return Ok(());
        }
        let name = wide(VALUE_NAME);
        let err = RegDeleteValueW(hkey, PCWSTR(name.as_ptr()));
        let _ = RegCloseKey(hkey);
        if err != ERROR_SUCCESS && err != ERROR_FILE_NOT_FOUND {
            return Err(format!("删除自启项失败: {}", err.0));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_value_wraps_path_in_quotes() {
        assert_eq!(
            run_value(Path::new(r"C:\Lumina\luminadesk.exe")),
            "\"C:\\Lumina\\luminadesk.exe\""
        );
    }

    #[test]
    fn run_value_keeps_spaces_inside_quotes() {
        assert_eq!(
            run_value(Path::new(r"C:\Program Files\Lumina Desk\app.exe")),
            "\"C:\\Program Files\\Lumina Desk\\app.exe\""
        );
    }

    #[test]
    fn matches_ignores_ascii_case_and_surrounding_spaces() {
        let exe = Path::new(r"C:\Tools\App.exe");
        assert!(matches("  \"c:\\tools\\app.exe\"  ", exe));
    }

    #[test]
    fn matches_rejects_other_path() {
        assert!(!matches(
            "\"C:\\Other\\app.exe\"",
            Path::new(r"C:\Tools\App.exe")
        ));
    }

    #[test]
    fn matches_rejects_unquoted_value() {
        // 旧值/手工值未加引号：视为与当前命令不一致，UI 会要求重新开启
        assert!(!matches(
            r"C:\Tools\App.exe",
            Path::new(r"C:\Tools\App.exe")
        ));
    }
}
