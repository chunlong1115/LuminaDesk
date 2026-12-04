//! 基础毛玻璃（M1-06）：每屏共享壁纸纹理 + GPU 模糊。
//!
//! 设计约束（见 `docs/spike/2026-12-04-batch0-spikes.md` S1）：
//! - **一次采样，多处复用**：每台显示器只解码/降采样一张壁纸纹理，前端所有玻璃面板
//!   从同一张纹理按虚拟桌面坐标取区域；禁止逐容器 CPU 裁剪或 CPU 模糊。
//! - **先降采样再模糊**：按画质档位把壁纸缩到 1/4、1/8、1/16，模糊交给 WebView2
//!   合成器（CSS filter），CPU 只做一次缩放编码。
//! - **可降级**：采样失败或关闭玻璃时返回 `available=false`，前端使用半透明纯色 +
//!   轻噪点，绝不出现黑块或全透明。
//! - **代次**：每次采样递增 `generation`，前端丢弃比当前更旧的纹理，避免旧结果覆盖。
//!
//! 壁纸来源顺序：`TranscodedWallpaper`（已按桌面样式合成）→ 注册表原图 → 无（兜底）。
//! 变化监听：`WM_SETTINGCHANGE`/`WM_DISPLAYCHANGE` 事件（看门狗转发）+ 低频指纹兜底。

use std::io::Cursor;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};

use base64::Engine;
use serde::Serialize;

use crate::display::RectPx;
use crate::events::GLASS_CHANGED;

/// 壁纸变化防抖：连续事件合并为一次采样
const DEBOUNCE: Duration = Duration::from_millis(300);
/// 低频兜底检测间隔（系统事件之外的兜底）
const POLL_INTERVAL: Duration = Duration::from_secs(8);

/// 一张共享壁纸纹理（前端据此按虚拟桌面坐标裁剪每个玻璃面板）
#[derive(Debug, Clone, Serialize)]
pub struct GlassTexture {
    /// 纹理可用；false 时前端必须走半透明纯色兜底
    pub available: bool,
    /// 代次：每次采样递增；前端应忽略比当前更旧的代次
    pub generation: u64,
    /// 实际生效的画质档位（auto 已解析为具体档位）
    pub tier: String,
    /// 降采样倍数（4/8/16；0 = 兜底不采样）
    pub downsample: u32,
    /// PNG data URL（`data:image/png;base64,...`）
    pub data_url: Option<String>,
    pub texture_width: u32,
    pub texture_height: u32,
    /// 纹理覆盖的虚拟桌面范围（物理像素）
    pub virtual_bounds: Option<RectPx>,
    /// 主屏工作区（物理像素）；前端据此把窗口内逻辑坐标映射到纹理
    pub work_area: Option<RectPx>,
    /// 主屏缩放因子（逻辑像素 → 物理像素）
    pub scale_factor: f64,
    /// 来源：transcoded / registry / none
    pub source: String,
    /// 不可用原因（disabled / no-wallpaper / decode 等）
    pub reason: Option<String>,
}

/// 采样指纹：任一字段变化都需要重新采样
#[derive(Debug, Clone, PartialEq, Eq)]
struct Fingerprint {
    enabled: bool,
    tier: String,
    downsample: u32,
    virtual_bounds: Option<RectPx>,
    work_area: Option<RectPx>,
    scale_bits: u64,
    source: String,
    path: Option<String>,
    mtime_ns: u128,
    size: u64,
}

type Cache = Mutex<Option<(Fingerprint, GlassTexture)>>;

fn cache_cell() -> &'static Cache {
    static CACHE: OnceLock<Cache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn cache_lock() -> std::sync::MutexGuard<'static, Option<(Fingerprint, GlassTexture)>> {
    cache_cell().lock().unwrap_or_else(|e| e.into_inner())
}

fn cache_snapshot() -> Option<(Fingerprint, GlassTexture)> {
    cache_lock().clone()
}

fn cache_store(fp: Fingerprint, tex: GlassTexture) {
    *cache_lock() = Some((fp, tex));
}

static NEXT_GENERATION: AtomicU64 = AtomicU64::new(0);

fn next_generation() -> u64 {
    NEXT_GENERATION.fetch_add(1, Ordering::SeqCst) + 1
}

// ---- 纯函数：档位与尺寸（可单测） ----

/// 解析实际档位：显式档位原样返回；auto 在远程桌面/省电时降到性能优先，否则均衡。
pub fn resolve_tier(setting: &str, remote: bool, battery_saver: bool) -> &'static str {
    match setting {
        "high" => "high",
        "balanced" => "balanced",
        "performance" => "performance",
        _ => {
            if remote || battery_saver {
                "performance"
            } else {
                "balanced"
            }
        }
    }
}

/// 档位 → 降采样倍数；未知/兜底返回 0（不采样）
pub fn tier_downsample(tier: &str) -> u32 {
    match tier {
        "high" => 4,
        "balanced" => 8,
        "performance" => 16,
        _ => 0,
    }
}

/// 纹理目标尺寸：虚拟桌面物理尺寸 / 降采样倍数，至少 1×1
pub fn texture_size(bounds: RectPx, downsample: u32) -> (u32, u32) {
    let d = downsample.max(1) as i64;
    (
        (bounds.width.max(1) as i64 / d).max(1) as u32,
        (bounds.height.max(1) as i64 / d).max(1) as u32,
    )
}

// ---- 运行环境 ----

fn is_remote_session() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_REMOTESESSION};
    unsafe { GetSystemMetrics(SM_REMOTESESSION) != 0 }
}

fn display_context() -> (Option<RectPx>, Option<RectPx>, f64) {
    let snap = crate::display::snapshot();
    let primary = snap
        .displays
        .iter()
        .find(|d| d.primary)
        .or_else(|| snap.displays.first());
    let work = primary.map(|d| {
        if d.work_area.is_valid() {
            d.work_area
        } else {
            d.bounds
        }
    });
    let scale = primary.map(|d| d.scale_factor).unwrap_or(1.0);
    (snap.virtual_bounds, work, scale)
}

fn transcoded_path() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(PathBuf::from).map(|p| {
        p.join("Microsoft")
            .join("Windows")
            .join("Themes")
            .join("TranscodedWallpaper")
    })
}

fn registry_string(key: &str, value: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};

    let key_w: Vec<u16> = key.encode_utf16().chain([0]).collect();
    let value_w: Vec<u16> = value.encode_utf16().chain([0]).collect();
    let mut buf = [0u16; 1024];
    let mut size = (buf.len() * 2) as u32;
    let err = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            PCWSTR(key_w.as_ptr()),
            PCWSTR(value_w.as_ptr()),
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
    if end == 0 {
        return None;
    }
    Some(String::from_utf16_lossy(&buf[..end]))
}

fn file_stamp(path: &str) -> (u128, u64) {
    std::fs::metadata(path)
        .ok()
        .map(|m| {
            let modified = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            (modified, m.len())
        })
        .unwrap_or((0, 0))
}

/// 壁纸来源：优先 `TranscodedWallpaper`（已按填充/适应等样式合成），
/// 其次注册表原图；都不存在时返回 none（前端走纯色兜底）。
fn wallpaper_source() -> (String, Option<String>) {
    if let Some(path) = transcoded_path() {
        if path.is_file() {
            return (
                "transcoded".into(),
                Some(path.to_string_lossy().into_owned()),
            );
        }
    }
    if let Some(path) = registry_string("Control Panel\\Desktop", "WallPaper") {
        if !path.trim().is_empty() && std::path::Path::new(&path).is_file() {
            return ("registry".into(), Some(path));
        }
    }
    ("none".into(), None)
}

fn fingerprint_with(app: &tauri::AppHandle) -> Fingerprint {
    let settings = crate::persistence::settings::load(app);
    let tier = resolve_tier(&settings.glass_tier, is_remote_session(), false).to_string();
    let downsample = tier_downsample(&tier);
    let (virtual_bounds, work_area, scale) = display_context();
    let (source, path) = wallpaper_source();
    let (mtime_ns, size) = path.as_deref().map(file_stamp).unwrap_or((0, 0));
    Fingerprint {
        enabled: settings.glass_enabled,
        tier,
        downsample,
        virtual_bounds,
        work_area,
        scale_bits: scale.to_bits(),
        source,
        path,
        mtime_ns,
        size,
    }
}

// ---- 采样 ----

/// 解码壁纸并缩放到目标尺寸，输出 PNG 字节
fn decode_downsample(path: &str, width: u32, height: u32) -> Result<Vec<u8>, String> {
    let reader = image::ImageReader::open(path)
        .map_err(|e| format!("open: {e}"))?
        .with_guessed_format()
        .map_err(|e| format!("guess: {e}"))?;
    let img = reader.decode().map_err(|e| format!("decode: {e}"))?;
    let resized = img.resize_exact(width, height, image::imageops::FilterType::Triangle);
    let mut out = Cursor::new(Vec::new());
    resized
        .write_to(&mut out, image::ImageFormat::Png)
        .map_err(|e| format!("encode: {e}"))?;
    Ok(out.into_inner())
}

fn sample(fp: &Fingerprint) -> GlassTexture {
    let generation = next_generation();
    let mut tex = GlassTexture {
        available: false,
        generation,
        tier: fp.tier.clone(),
        downsample: fp.downsample,
        data_url: None,
        texture_width: 0,
        texture_height: 0,
        virtual_bounds: fp.virtual_bounds,
        work_area: fp.work_area,
        scale_factor: f64::from_bits(fp.scale_bits),
        source: fp.source.clone(),
        reason: None,
    };

    if !fp.enabled {
        tex.reason = Some("disabled".into());
        return tex;
    }
    if fp.downsample == 0 {
        tex.reason = Some("tier-fallback".into());
        return tex;
    }
    let (Some(bounds), Some(path)) = (fp.virtual_bounds, fp.path.as_deref()) else {
        tex.reason = Some("no-wallpaper".into());
        return tex;
    };
    if !bounds.is_valid() {
        tex.reason = Some("no-display".into());
        return tex;
    }
    let (tw, th) = texture_size(bounds, fp.downsample);
    match decode_downsample(path, tw, th) {
        Ok(png) => {
            let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
            tex.available = true;
            tex.data_url = Some(format!("data:image/png;base64,{b64}"));
            tex.texture_width = tw;
            tex.texture_height = th;
            log::debug!(
                "glass texture sampled: {}x{} downsample={} bytes={}",
                tw,
                th,
                fp.downsample,
                png.len()
            );
        }
        Err(e) => {
            log::warn!("glass wallpaper decode failed ({path}): {e}");
            tex.reason = Some(format!("decode: {e}"));
        }
    }
    tex
}

fn emit_texture(app: &tauri::AppHandle, tex: &GlassTexture) {
    use tauri::Emitter;
    if let Err(e) = app.emit(GLASS_CHANGED, tex) {
        log::warn!("emit glass-changed failed: {e}");
    }
}

/// 读取当前纹理；指纹未变时复用缓存。
pub fn current(app: &tauri::AppHandle) -> GlassTexture {
    let fp = fingerprint_with(app);
    if let Some((cached_fp, tex)) = cache_snapshot() {
        if cached_fp == fp {
            return tex;
        }
    }
    let tex = sample(&fp);
    cache_store(fp, tex.clone());
    tex
}

/// 强制重新采样并广播（手动刷新/设置变更）。
pub fn refresh_and_emit(app: &tauri::AppHandle) -> GlassTexture {
    let fp = fingerprint_with(app);
    let tex = sample(&fp);
    cache_store(fp, tex.clone());
    emit_texture(app, &tex);
    tex
}

fn refresh_if_changed(app: &tauri::AppHandle) {
    let fp = fingerprint_with(app);
    if let Some((cached_fp, _)) = cache_snapshot() {
        if cached_fp == fp {
            return;
        }
    }
    let tex = sample(&fp);
    cache_store(fp, tex.clone());
    log::info!(
        "glass refreshed: available={} tier={} source={} reason={:?}",
        tex.available,
        tex.tier,
        tex.source,
        tex.reason
    );
    emit_texture(app, &tex);
}

// ---- 变化监听 ----

static NOTIFY_TX: OnceLock<std::sync::mpsc::Sender<()>> = OnceLock::new();

/// 请求一次壁纸/显示器变化检查（看门狗在 WM_SETTINGCHANGE/WM_DISPLAYCHANGE 时调用）。
/// 内部按 300ms 防抖合并，采样只发生在纹理确实变化时。
pub fn notify_change() {
    if let Some(tx) = NOTIFY_TX.get() {
        let _ = tx.send(());
    }
}

/// 启动壁纸变化监听线程：事件驱动（防抖） + 低频指纹兜底。
pub fn spawn_watcher(app: tauri::AppHandle) {
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    if NOTIFY_TX.set(tx).is_err() {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("glass-watcher".into())
        .spawn(move || {
            let mut last_poll = Instant::now();
            loop {
                match rx.recv_timeout(Duration::from_millis(500)) {
                    Ok(()) => {
                        // 防抖：把 300ms 内的连续事件合并为一次采样
                        let deadline = Instant::now() + DEBOUNCE;
                        loop {
                            let remain = deadline.saturating_duration_since(Instant::now());
                            if remain.is_zero() {
                                break;
                            }
                            match rx.recv_timeout(remain) {
                                Ok(()) => continue,
                                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => break,
                                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
                            }
                        }
                        refresh_if_changed(&app);
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                        if last_poll.elapsed() >= POLL_INTERVAL {
                            last_poll = Instant::now();
                            refresh_if_changed(&app);
                        }
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
        });
    if let Err(e) = spawned {
        log::warn!("glass watcher spawn failed: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i32, y: i32, w: i32, h: i32) -> RectPx {
        RectPx {
            x,
            y,
            width: w,
            height: h,
        }
    }

    #[test]
    fn tier_resolution_prefers_explicit_choice() {
        assert_eq!(resolve_tier("high", true, true), "high");
        assert_eq!(resolve_tier("balanced", true, true), "balanced");
        assert_eq!(resolve_tier("performance", false, false), "performance");
    }

    #[test]
    fn tier_resolution_auto_degrades() {
        assert_eq!(resolve_tier("auto", false, false), "balanced");
        assert_eq!(
            resolve_tier("auto", true, false),
            "performance",
            "远程桌面直接性能优先"
        );
        assert_eq!(
            resolve_tier("auto", false, true),
            "performance",
            "省电模式降档"
        );
        assert_eq!(
            resolve_tier("unknown", false, false),
            "balanced",
            "非法档位回落 auto"
        );
    }

    #[test]
    fn downsample_matches_tier_table() {
        assert_eq!(tier_downsample("high"), 4);
        assert_eq!(tier_downsample("balanced"), 8);
        assert_eq!(tier_downsample("performance"), 16);
        assert_eq!(tier_downsample("auto"), 0);
        assert_eq!(tier_downsample("bogus"), 0);
    }

    #[test]
    fn texture_size_divides_virtual_bounds() {
        let vb = rect(0, 0, 1920, 1080);
        assert_eq!(texture_size(vb, 8), (240, 135));
        assert_eq!(texture_size(vb, 4), (480, 270));
        assert_eq!(texture_size(vb, 16), (120, 67));
    }

    #[test]
    fn texture_size_never_zero() {
        assert_eq!(texture_size(rect(0, 0, 1, 1), 16), (1, 1));
        // 非法边界也至少 1×1，避免下游除零/空图
        assert_eq!(texture_size(rect(0, 0, 0, -5), 8), (1, 1));
    }

    #[test]
    fn fingerprint_equality_is_field_wise() {
        let a = Fingerprint {
            enabled: true,
            tier: "balanced".into(),
            downsample: 8,
            virtual_bounds: Some(rect(0, 0, 1920, 1080)),
            work_area: Some(rect(0, 0, 1920, 1032)),
            scale_bits: 1.0f64.to_bits(),
            source: "transcoded".into(),
            path: Some("C:\\wall.jpg".into()),
            mtime_ns: 1,
            size: 2,
        };
        assert_eq!(a.clone(), a);
        let mut b = a.clone();
        b.mtime_ns = 3;
        assert_ne!(a, b, "壁纸修改时间变化必须触发重采样");
        let mut c = a.clone();
        c.tier = "high".into();
        assert_ne!(a, c, "档位变化必须触发重采样");
    }

    /// 真实壁纸采样冒烟（不进 CI；验证本机 TranscodableWallpaper + JPEG 解码 + 降采样）：
    /// `cargo test --lib glass::tests::sample_runtime_smoke -- --ignored --nocapture`
    #[test]
    #[ignore = "需要真实桌面壁纸，手动执行"]
    fn sample_runtime_smoke() {
        let (virtual_bounds, work_area, scale) = display_context();
        let (source, path) = wallpaper_source();
        println!(
            "glass runtime: source={source} path={path:?} virtual={virtual_bounds:?} work={work_area:?} scale={scale}"
        );
        let (mtime_ns, size) = path.as_deref().map(file_stamp).unwrap_or((0, 0));
        let fp = Fingerprint {
            enabled: true,
            tier: "balanced".into(),
            downsample: 8,
            virtual_bounds,
            work_area,
            scale_bits: scale.to_bits(),
            source,
            path,
            mtime_ns,
            size,
        };
        let tex = sample(&fp);
        assert!(tex.available, "壁纸应可采样，实际 reason={:?}", tex.reason);
        let url = tex.data_url.clone().unwrap_or_default();
        assert!(
            url.starts_with("data:image/png;base64,"),
            "应输出 PNG data URL"
        );
        assert!(tex.texture_width > 0 && tex.texture_height > 0);
        println!(
            "glass texture: {}x{} downsample={} base64_len={}",
            tex.texture_width,
            tex.texture_height,
            tex.downsample,
            url.len()
        );
    }
}
