//! 持久化：JSON 原子写入（tmp→sync_all→rename，保留 .bak 回退）。
//! 阶段 1 交付本模块 + 单元测试；Store trait 在引入新存储后端时替换实现。

pub mod migration;
pub mod models;
pub mod settings;

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::de::DeserializeOwned;
use serde::Serialize;

/// 当前配置 schema 版本（M1 起统一为 2）
pub const CURRENT_SCHEMA_VERSION: u32 = 2;

/// serde 缺省值：旧文件没有版本号时按 v1 处理
pub fn default_schema_version() -> u32 {
    1
}

/// 屏内布局的缺省显示器标识（v1 数据全部归入主屏）
pub fn default_display_id() -> String {
    "primary".into()
}

/// 配置只读状态：迁移失败或遇到更高版本时禁止写回，保护用户数据
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ConfigStatus {
    pub read_only: bool,
    pub schema_version: u32,
    pub reason: Option<String>,
    pub config_dir: Option<String>,
}

impl Default for ConfigStatus {
    fn default() -> Self {
        Self {
            read_only: false,
            schema_version: CURRENT_SCHEMA_VERSION,
            reason: None,
            config_dir: None,
        }
    }
}

static WRITE_LOCK: Mutex<()> = Mutex::new(());
static CONFIG_STATUS: Mutex<ConfigStatus> = Mutex::new(ConfigStatus {
    read_only: false,
    schema_version: CURRENT_SCHEMA_VERSION,
    reason: None,
    config_dir: None,
});

pub fn set_config_status(status: ConfigStatus) {
    let mut guard = CONFIG_STATUS.lock().unwrap_or_else(|e| e.into_inner());
    *guard = status;
}

pub fn config_status() -> ConfigStatus {
    CONFIG_STATUS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

pub fn is_read_only() -> bool {
    config_status().read_only
}

/// 写入门禁：只读模式下拒绝所有配置写入
pub fn guard_write() -> Result<(), String> {
    let status = config_status();
    if status.read_only {
        return Err(format!(
            "配置处于只读模式：{}",
            status.reason.unwrap_or_else(|| "未知原因".into())
        ));
    }
    Ok(())
}

/// 单写者事务：先检查只读，再串行执行「读 → 改 → 写」，避免并发丢更新
pub fn with_config_write<T>(f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    guard_write()?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    f()
}

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("serialize error: {0}")]
    Serialize(#[from] serde_json::Error),
}

/// 原子写入：写 *.tmp → sync_all → rename 覆盖（Windows 上即原子替换）；
/// 覆盖前把现有文件复制为 *.bak。
pub fn atomic_write<P: AsRef<Path>, T: Serialize>(path: P, value: &T) -> Result<(), StoreError> {
    let path = path.as_ref();
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = tmp_path(path);
    let json = serde_json::to_vec_pretty(value)?;

    let mut f = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&tmp)?;
    f.write_all(&json)?;
    f.sync_all()?;
    drop(f);

    // 覆盖前保留 .bak（存在旧文件才备份）
    if path.exists() {
        let bak = bak_path(path);
        let _ = fs::remove_file(&bak);
        fs::copy(path, &bak)?;
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

/// 读取：主文件损坏时自动回退 .bak；两者皆失败返回 None（调用方用默认值）。
pub fn load_with_fallback<P: AsRef<Path>, T: DeserializeOwned>(path: P) -> Option<T> {
    let path = path.as_ref();
    match fs::read(path)
        .and_then(|bytes| serde_json::from_slice(&bytes).map_err(std::io::Error::other))
    {
        Ok(v) => Some(v),
        Err(_) => {
            let bak = bak_path(path);
            fs::read(&bak)
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        }
    }
}

fn tmp_path(path: &Path) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(".tmp");
    PathBuf::from(s)
}

fn bak_path(path: &Path) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(".bak");
    PathBuf::from(s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static SEQ: AtomicU32 = AtomicU32::new(0);

    /// 每个测试独立的子目录（测试并行运行，禁止共享目录 + remove_dir_all 全局清理——
    /// 曾实测并发互删导致偶发失败）
    fn unique_dir(name: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        let d = std::env::temp_dir().join(format!("lumina-persist-{name}-{n}"));
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn unique_file(dir: &Path, name: &str) -> PathBuf {
        dir.join(format!("{name}.json"))
    }

    #[test]
    fn roundtrip_and_bak() {
        let dir = unique_dir("rt");
        let p = unique_file(&dir, "rt");
        atomic_write(&p, &serde_json::json!({"a": 1})).unwrap();
        let v: serde_json::Value = load_with_fallback(&p).unwrap();
        assert_eq!(v["a"], 1);

        // 第二次写：.bak 应保留旧内容
        atomic_write(&p, &serde_json::json!({"a": 2})).unwrap();
        let v2: serde_json::Value = load_with_fallback(&p).unwrap();
        assert_eq!(v2["a"], 2);
        let bak: serde_json::Value =
            serde_json::from_slice(&fs::read(bak_path(&p)).unwrap()).unwrap();
        assert_eq!(bak["a"], 1);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn corruption_falls_back_to_bak() {
        let dir = unique_dir("corrupt");
        let p = unique_file(&dir, "corrupt");
        atomic_write(&p, &serde_json::json!({"ok": true})).unwrap();
        atomic_write(&p, &serde_json::json!({"ok": "second"})).unwrap();
        // 主文件写入垃圾字节
        std::fs::File::create(&p)
            .unwrap()
            .write_all(b"{{{garbage")
            .unwrap();
        let v: serde_json::Value = load_with_fallback(&p).unwrap();
        // 回退到 .bak（第一次写入的内容）
        assert_eq!(v["ok"], true);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn both_missing_returns_none() {
        let dir = unique_dir("missing");
        let p = unique_file(&dir, "missing");
        let v: Option<serde_json::Value> = load_with_fallback(&p);
        assert!(v.is_none());
        fs::remove_dir_all(&dir).ok();
    }
}
