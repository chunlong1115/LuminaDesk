//! 会话标记：记录上次是否正常退出，供启动自愈判断是否需要重绘壁纸。
//!
//! 启动时写入标记；正常退出删除标记；崩溃/强杀时标记残留。
//! 下次启动若发现标记存在，说明壁纸可能残留容器的最后一帧，需要自愈。
//! 正常重启则跳过重绘，避免每次启动都触发壁纸闪烁。

use std::path::{Path, PathBuf};

/// 标记文件名
const FLAG_FILE: &str = "running.flag";

/// 标记文件完整路径
pub fn flag_path(dir: &Path) -> PathBuf {
    dir.join(FLAG_FILE)
}

/// 上次是否非正常退出（标记存在）
pub fn is_dirty_exit(dir: &Path) -> bool {
    flag_path(dir).exists()
}

/// 开始本次会话：创建标记文件，并返回上次是否非正常退出。
/// 写失败由调用方决定兜底策略（无法记录时保守自愈更安全）。
pub fn begin_session(dir: &Path) -> std::io::Result<bool> {
    let dirty = is_dirty_exit(dir);
    std::fs::create_dir_all(dir)?;
    std::fs::write(flag_path(dir), b"1")?;
    Ok(dirty)
}

/// 正常退出：删除标记，下次启动不再触发自愈。幂等，失败静默。
pub fn end_session(dir: &Path) {
    let _ = std::fs::remove_file(flag_path(dir));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// 每个用例独立的临时目录，避免并行测试互相干扰
    fn temp_dir(name: &str) -> PathBuf {
        static SEQ: AtomicU32 = AtomicU32::new(0);
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        std::env::temp_dir().join(format!("lumina-session-{name}-{}-{n}", std::process::id()))
    }

    #[test]
    fn flag_path_joins_run_flag() {
        let dir = Path::new("C:\\Lumina");
        assert_eq!(flag_path(dir), dir.join("running.flag"));
    }

    #[test]
    fn first_session_is_clean() {
        let dir = temp_dir("first");
        assert!(!begin_session(&dir).expect("写入标记失败"));
        assert!(is_dirty_exit(&dir), "会话开始后标记应存在");
        end_session(&dir);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn crash_leaves_dirty_marker_for_next_start() {
        let dir = temp_dir("crash");
        assert!(!begin_session(&dir).expect("首次写入失败"));
        // 模拟崩溃：不调用 end_session，直接再次启动
        assert!(begin_session(&dir).expect("再次写入失败"));
        end_session(&dir);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clean_exit_clears_marker() {
        let dir = temp_dir("clean");
        begin_session(&dir).expect("写入失败");
        end_session(&dir);
        assert!(!is_dirty_exit(&dir));
        assert!(!begin_session(&dir).expect("重启写入失败"));
        end_session(&dir);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn end_session_is_idempotent() {
        let dir = temp_dir("idempotent");
        end_session(&dir);
        end_session(&dir);
        assert!(!is_dirty_exit(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn begin_session_creates_missing_directory() {
        let dir = temp_dir("nested").join("a").join("b");
        assert!(!begin_session(&dir).expect("应自动创建目录"));
        assert!(is_dirty_exit(&dir));
        end_session(&dir);
        // 清理最外层
        let _ = std::fs::remove_dir_all(dir.parent().unwrap().parent().unwrap());
    }
}
