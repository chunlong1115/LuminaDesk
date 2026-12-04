//! 全局媒体会话（Windows SMTC / GlobalSystemMediaTransportControls）。
//! 单工作线程：MTA 初始化 → 持有 SessionManager → 按订阅周期采样并广播。
//! 前端引用计数 0→1 启动线程、1→0 停摆（与 stats 模块一致的启停约定），
//! 采样/控制命令均在独立线程执行，绝不阻塞 UI 主线程。
//!
//! 封面只在换曲时读取并转 base64 data URL，避免每秒事件携带大载荷。

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use windows::Foundation::TimeSpan;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession, GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionMediaProperties,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
};
use windows::Storage::Streams::DataReader;
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

use crate::events::MEDIA_CHANGED;

/// 采样间隔（毫秒）：播放状态/进度约 1s 刷新一次
pub const POLL_INTERVAL_MS: u64 = 1000;

/// 封面体积上限（字节）：超过视为异常封面，直接放弃
pub const MAX_ARTWORK_BYTES: u64 = 8 * 1024 * 1024;

/// 单次快照（lumina://media-changed 载荷）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MediaSnapshot {
    /// 当前是否存在媒体会话
    pub has_session: bool,
    /// 曲目标识（标题+歌手+专辑哈希；换曲才重新取封面）
    pub track_id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    /// 是否正在播放
    pub playing: bool,
    /// 播放位置 / 总时长（毫秒）
    pub position_ms: u64,
    pub duration_ms: u64,
    /// 封面：字段缺省 = 未变化（前端沿用上次）；null = 明确无封面；字符串 = data URL
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artwork: Option<Option<String>>,
}

impl MediaSnapshot {
    /// 空快照（无会话）——const 以便直接初始化全局 Mutex
    const fn empty() -> Self {
        Self {
            has_session: false,
            track_id: String::new(),
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            playing: false,
            position_ms: 0,
            duration_ms: 0,
            artwork: None,
        }
    }
}

// ---- 纯函数（可单测） ----

/// 曲目标识：FNV-1a 64 位十六进制。字段间加分隔字节，避免拼接歧义。
pub fn track_id(title: &str, artist: &str, album: &str) -> String {
    const OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x0000_0100_0000_01b3;
    let mut hash = OFFSET;
    for part in [title, artist, album] {
        for b in part.as_bytes() {
            hash ^= u64::from(*b);
            hash = hash.wrapping_mul(PRIME);
        }
        hash ^= 0xff; // 字段分隔符（非 ASCII，正常文本不会出现在此处影响语义）
        hash = hash.wrapping_mul(PRIME);
    }
    format!("{hash:016x}")
}

/// WinRT TimeSpan（100ns 刻度）→ 毫秒；负值归零。
pub fn timespan_to_ms(ts: TimeSpan) -> u64 {
    const TICKS_PER_MS: i64 = 10_000;
    if ts.Duration <= 0 {
        0
    } else {
        (ts.Duration as u64) / TICKS_PER_MS as u64
    }
}

/// 播放进度钳位：0..=duration；duration 为 0（直播/未知）时归零。
pub fn clamp_progress(position_ms: u64, duration_ms: u64) -> u64 {
    if duration_ms == 0 {
        0
    } else {
        position_ms.min(duration_ms)
    }
}

/// 封面格式嗅探（SMTC 缩略图多为 PNG/JPEG，兜底 PNG）。
pub fn guess_image_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        "image/png"
    }
}

// ---- 全局状态 ----

type Manager = GlobalSystemMediaTransportControlsSessionManager;

/// 最近一次快照（media_get 回读；事件未发送时也能补水）
static LATEST: Mutex<MediaSnapshot> = Mutex::new(MediaSnapshot::empty());
/// 最近曲目的封面（media_get 回读时补齐）
static ARTWORK: Mutex<Option<String>> = Mutex::new(None);

/// 订阅引用计数：>0 时工作线程存活
static SUBSCRIBERS: AtomicUsize = AtomicUsize::new(0);
/// 停止标志：计数归零时置位，工作线程唤醒即退
static STOP: AtomicBool = AtomicBool::new(false);
/// 订阅/退订的启停动作互斥（多窗口并发调用时串行化）
static LIFECYCLE: Mutex<()> = Mutex::new(());
/// 工作线程句柄（stop 时 join 用）
static HANDLE: Mutex<Option<std::thread::JoinHandle<()>>> = Mutex::new(None);
/// 命令通道（播放暂停/上一首/下一首）
static SENDER: Mutex<Option<Sender<MediaCommand>>> = Mutex::new(None);

/// 播放控制命令（工作线程内执行）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MediaCommand {
    PlayPause,
    Next,
    Previous,
}

/// 工作线程内的播放器缓存
struct WorkerState {
    /// 当前曲目标识（用于判定换曲）
    last_track: String,
    /// 上次广播的快照（去重，无变化不 emit）
    last_emitted: MediaSnapshot,
}

impl Default for WorkerState {
    fn default() -> Self {
        Self {
            last_track: String::new(),
            last_emitted: MediaSnapshot::empty(),
        }
    }
}

/// 前端订阅（enabled=true）或退订（false）；返回当前引用计数。
/// 计数 0→1 启动工作线程；1→0 置停止位并 join（阻塞 ≤1 个采样间隔）。退订幂等。
pub fn set_subscribed(app: AppHandle, enabled: bool) -> usize {
    let _guard = LIFECYCLE.lock().unwrap();
    if enabled {
        let n = SUBSCRIBERS.fetch_add(1, Ordering::SeqCst) + 1;
        if n == 1 && start_worker(app).is_err() {
            // 启动失败：回滚计数，下次订阅重试
            SUBSCRIBERS.fetch_sub(1, Ordering::SeqCst);
            return 0;
        }
        n
    } else {
        let prev = SUBSCRIBERS
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |c| {
                if c > 0 {
                    Some(c - 1)
                } else {
                    None
                }
            })
            .unwrap_or(0);
        let n = prev.saturating_sub(1);
        if prev > 0 && n == 0 {
            stop_worker();
        }
        n
    }
}

fn start_worker(app: AppHandle) -> Result<(), String> {
    STOP.store(false, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel::<MediaCommand>();
    let (init_tx, init_rx) = mpsc::channel::<Result<(), String>>();
    let handle = std::thread::Builder::new()
        .name("lumina-media".into())
        .spawn(move || media_loop(app, rx, init_tx))
        .map_err(|e| e.to_string())?;

    // 等待 SMTC 管理器就绪：失败直接回滚，避免空订阅永不重试
    match init_rx.recv_timeout(Duration::from_secs(5)) {
        Ok(Ok(())) => {
            *SENDER.lock().unwrap() = Some(tx);
            *HANDLE.lock().unwrap() = Some(handle);
            Ok(())
        }
        Ok(Err(e)) => {
            let _ = handle.join();
            Err(e)
        }
        Err(_) => {
            STOP.store(true, Ordering::Relaxed);
            let _ = handle.join();
            Err("media worker init timeout".into())
        }
    }
}

fn stop_worker() {
    STOP.store(true, Ordering::Relaxed);
    // 丢弃命令发送端：工作线程的 recv_timeout 立即返回 Disconnected 而退出
    *SENDER.lock().unwrap() = None;
    if let Some(handle) = HANDLE.lock().unwrap().take() {
        let _ = handle.join(); // 最多等待一个采样间隔
    }
}

fn send_command(cmd: MediaCommand) -> Result<(), String> {
    let sender = SENDER
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "no media session".to_string())?;
    sender.send(cmd).map_err(|e| e.to_string())
}

/// 工作线程主循环：命令唤醒即时执行，否则按 1Hz 采样
fn media_loop(app: AppHandle, rx: Receiver<MediaCommand>, init_tx: Sender<Result<(), String>>) {
    unsafe {
        if let Err(e) = RoInitialize(RO_INIT_MULTITHREADED) {
            log::warn!("media RoInitialize failed: {e}");
        }
    }
    let manager = match Manager::RequestAsync().and_then(|op| op.get()) {
        Ok(m) => m,
        Err(e) => {
            log::warn!("SMTC manager init failed: {e}");
            let _ = init_tx.send(Err(format!("SMTC init failed: {e}")));
            return;
        }
    };
    let _ = init_tx.send(Ok(()));

    let mut state = WorkerState::default();
    // 订阅后立即采样一次，避免首帧空快照导致灵动岛/组件延迟 1s 出现
    poll_once(&app, &manager, &mut state);
    loop {
        if STOP.load(Ordering::Relaxed) {
            break;
        }
        match rx.recv_timeout(Duration::from_millis(POLL_INTERVAL_MS)) {
            Ok(cmd) => {
                execute_command(&manager, cmd);
                // 连续点击：把队列里剩余命令一并执行
                while let Ok(next) = rx.try_recv() {
                    execute_command(&manager, next);
                }
                poll_once(&app, &manager, &mut state);
            }
            Err(RecvTimeoutError::Timeout) => poll_once(&app, &manager, &mut state),
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
}

fn execute_command(manager: &Manager, cmd: MediaCommand) {
    let Ok(session) = manager.GetCurrentSession() else {
        return;
    };
    let result = match cmd {
        MediaCommand::PlayPause => session.TryTogglePlayPauseAsync().and_then(|op| op.get()),
        MediaCommand::Next => session.TrySkipNextAsync().and_then(|op| op.get()),
        MediaCommand::Previous => session.TrySkipPreviousAsync().and_then(|op| op.get()),
    };
    if let Err(e) = result {
        log::warn!("media command failed: {e}");
    }
}

fn poll_once(app: &AppHandle, manager: &Manager, state: &mut WorkerState) {
    let snapshot = match manager.GetCurrentSession() {
        Ok(session) => snapshot_for(&session, state),
        Err(_) => {
            // 会话消失：重置曲目缓存，同一首歌重新出现时能重新取封面
            state.last_track.clear();
            MediaSnapshot::empty()
        }
    };
    if snapshot == state.last_emitted {
        return;
    }
    if let Some(art) = &snapshot.artwork {
        *ARTWORK.lock().unwrap() = art.clone();
    }
    *LATEST.lock().unwrap() = snapshot.clone();
    state.last_emitted = snapshot.clone();
    if let Err(e) = app.emit(MEDIA_CHANGED, &snapshot) {
        log::warn!("media-changed emit failed: {e}");
    }
}

fn snapshot_for(
    session: &GlobalSystemMediaTransportControlsSession,
    state: &mut WorkerState,
) -> MediaSnapshot {
    let playing = session
        .GetPlaybackInfo()
        .ok()
        .and_then(|info| info.PlaybackStatus().ok())
        .map(|s| s == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
        .unwrap_or(false);

    let (position_ms, duration_ms) = session
        .GetTimelineProperties()
        .ok()
        .map(|t| {
            let start = t.StartTime().map(timespan_to_ms).unwrap_or(0);
            let end = t.EndTime().map(timespan_to_ms).unwrap_or(0);
            let pos = t.Position().map(timespan_to_ms).unwrap_or(0);
            let duration = end.saturating_sub(start);
            (
                clamp_progress(pos.saturating_sub(start), duration),
                duration,
            )
        })
        .unwrap_or((0, 0));

    let props = session
        .TryGetMediaPropertiesAsync()
        .ok()
        .and_then(|op| op.get().ok());
    let (title, artist, album) = match props.as_ref() {
        Some(p) => (
            p.Title().map(|h| h.to_string_lossy()).unwrap_or_default(),
            p.Artist().map(|h| h.to_string_lossy()).unwrap_or_default(),
            p.AlbumTitle()
                .map(|h| h.to_string_lossy())
                .unwrap_or_default(),
        ),
        None => (String::new(), String::new(), String::new()),
    };

    let track = track_id(&title, &artist, &album);
    let mut artwork = None;
    if track != state.last_track {
        state.last_track = track.clone();
        artwork = Some(props.as_ref().and_then(read_thumbnail));
    }

    MediaSnapshot {
        has_session: true,
        track_id: track,
        title,
        artist,
        album,
        playing,
        position_ms,
        duration_ms,
        artwork,
    }
}

/// 读取 SMTC 缩略图并转 data URL；任何一步失败都返回 None（封面缺失不影响其他信息）。
fn read_thumbnail(
    props: &GlobalSystemMediaTransportControlsSessionMediaProperties,
) -> Option<String> {
    let reference = props.Thumbnail().ok()?;
    let stream = reference.OpenReadAsync().ok()?.get().ok()?;
    let size = stream.Size().ok()?;
    if size == 0 || size > MAX_ARTWORK_BYTES {
        return None;
    }
    let input = stream.GetInputStreamAt(0).ok()?;
    let reader = DataReader::CreateDataReader(&input).ok()?;
    let loaded = reader.LoadAsync(size as u32).ok()?.get().ok()?;
    if loaded == 0 {
        return None;
    }
    let mut buf = vec![0u8; loaded as usize];
    reader.ReadBytes(&mut buf).ok()?;
    let mime = guess_image_mime(&buf);
    let b64 = base64::engine::general_purpose::STANDARD.encode(&buf);
    Some(format!("data:{mime};base64,{b64}"))
}

/// 供前端补水：当前快照 + 封面缓存。
fn current_snapshot() -> MediaSnapshot {
    let mut snapshot = LATEST.lock().unwrap().clone();
    let artwork = ARTWORK.lock().unwrap().clone();
    snapshot.artwork = if snapshot.has_session {
        Some(artwork)
    } else {
        None
    };
    snapshot
}

// ---- Tauri 命令 ----

#[tauri::command]
pub fn media_get() -> MediaSnapshot {
    current_snapshot()
}

#[tauri::command]
pub fn media_subscribe(app: AppHandle, enabled: bool) -> usize {
    set_subscribed(app, enabled)
}

#[tauri::command]
pub fn media_play_pause() -> Result<(), String> {
    send_command(MediaCommand::PlayPause)
}

#[tauri::command]
pub fn media_next() -> Result<(), String> {
    send_command(MediaCommand::Next)
}

#[tauri::command]
pub fn media_previous() -> Result<(), String> {
    send_command(MediaCommand::Previous)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn track_id_is_stable_and_distinct() {
        let a = track_id("起风了", "买辣椒也用券", "起风了");
        assert_eq!(a, track_id("起风了", "买辣椒也用券", "起风了"));
        assert_ne!(a, track_id("起风了", "其他歌手", "起风了"));
        assert_ne!(a, track_id("起风了", "买辣椒也用券", "其他专辑"));
        assert_eq!(a.len(), 16);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn timespan_converts_ticks_to_ms() {
        assert_eq!(
            timespan_to_ms(TimeSpan {
                Duration: 10_000_000
            }),
            1000
        );
        assert_eq!(timespan_to_ms(TimeSpan { Duration: 0 }), 0);
        assert_eq!(timespan_to_ms(TimeSpan { Duration: -5000 }), 0);
    }

    #[test]
    fn progress_clamped_to_duration() {
        assert_eq!(clamp_progress(30_000, 120_000), 30_000);
        assert_eq!(clamp_progress(200_000, 120_000), 120_000);
        assert_eq!(clamp_progress(30_000, 0), 0);
    }

    #[test]
    fn image_mime_sniffing() {
        assert_eq!(
            guess_image_mime(&[0x89, b'P', b'N', b'G', 0x0D]),
            "image/png"
        );
        assert_eq!(guess_image_mime(&[0xFF, 0xD8, 0xFF, 0xE0]), "image/jpeg");
        assert_eq!(guess_image_mime(b"GIF89a"), "image/gif");
        let mut webp = b"RIFF".to_vec();
        webp.extend_from_slice(&[0, 0, 0, 0]);
        webp.extend_from_slice(b"WEBP");
        assert_eq!(guess_image_mime(&webp), "image/webp");
        assert_eq!(guess_image_mime(&[]), "image/png");
    }
}
