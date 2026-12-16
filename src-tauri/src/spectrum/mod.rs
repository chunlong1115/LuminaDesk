//! 音频频谱（WASAPI 环回采集）。
//!
//! 边界约定：
//! - 只输出频段能量电平，不录音、不落盘、不上传；
//! - 前端引用计数 0→1 启动采集线程，1→0 停止（按需采集，无订阅零开销）；
//! - 默认渲染端点共享模式 + LOOPBACK，50ms 节拍（约 20 fps）；
//! - 无声源/静音时输出全零并标记，静默降级不报错（后台自动重试）。

use std::f32::consts::PI;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use windows::Win32::Media::Audio::{
    eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator,
    WAVEFORMATEXTENSIBLE, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_LOOPBACK,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    COINIT_MULTITHREADED,
};

use crate::events::SPECTRUM_CHANGED;

/// 频段数量（前端柱状条数）
pub const BAND_COUNT: usize = 32;
/// FFT 窗口长度（2 的幂）
pub const FFT_SIZE: usize = 1024;
/// 采集/广播节拍（毫秒，约 20 fps）
pub const INTERVAL_MS: u64 = 50;
/// 静音阈值（RMS；低于该值视为无可闻输出）
pub const SILENCE_RMS: f32 = 0.002;
/// 采集失败后的重试间隔
const RETRY_MS: u64 = 3000;
/// 频谱有效频率下限/上限（Hz）
const MIN_FREQ: f32 = 40.0;
const MAX_FREQ: f32 = 16_000.0;
/// 平滑系数：上升快、回落慢
const ATTACK: f32 = 0.62;
const DECAY: f32 = 0.2;
/// 环路缓冲上限（防止长时间积压）
const MAX_BUFFERED: usize = FFT_SIZE * 8;

/// 单帧频谱快照（lumina://spectrum-changed 载荷）。
/// 只有能量电平，不包含任何音频数据。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SpectrumSnapshot {
    /// 是否成功连接默认输出端点
    pub has_source: bool,
    /// 当前是否无可闻输出（静音/暂停/无数据）
    pub silent: bool,
    /// 频段数（= levels.len()）
    pub bands: usize,
    /// 各频段电平（0..=1，低频 → 高频）
    pub levels: Vec<f32>,
}

impl SpectrumSnapshot {
    /// 空快照（无输出端点）
    pub fn empty() -> Self {
        Self {
            has_source: false,
            silent: true,
            bands: BAND_COUNT,
            levels: vec![0.0; BAND_COUNT],
        }
    }
}

// ---- 纯函数（可单测） ----

/// Hann 窗（端点收窄，减少频谱泄漏）。
pub fn hann_window(n: usize) -> Vec<f32> {
    if n <= 1 {
        return vec![1.0; n];
    }
    (0..n)
        .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / (n - 1) as f32).cos()))
        .collect()
}

/// 原地 radix-2 Cooley–Tukey FFT（长度必须为 2 的幂）。
pub fn fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    if n <= 1 || im.len() != n || !n.is_power_of_two() {
        return;
    }
    // 位反转置换
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    // 蝶形运算
    let mut len = 2usize;
    while len <= n {
        let angle = -2.0 * PI / len as f32;
        let (wr, wi) = (angle.cos(), angle.sin());
        let half = len / 2;
        let mut start = 0usize;
        while start < n {
            let mut cur_r = 1.0f32;
            let mut cur_i = 0.0f32;
            for k in 0..half {
                let a = start + k;
                let b = a + half;
                let vr = re[b] * cur_r - im[b] * cur_i;
                let vi = re[b] * cur_i + im[b] * cur_r;
                let ur = re[a];
                let ui = im[a];
                re[a] = ur + vr;
                im[a] = ui + vi;
                re[b] = ur - vr;
                im[b] = ui - vi;
                let next_r = cur_r * wr - cur_i * wi;
                cur_i = cur_r * wi + cur_i * wr;
                cur_r = next_r;
            }
            start += len;
        }
        len <<= 1;
    }
}

/// 均方根（用于静音判定）。
pub fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f32 = samples.iter().map(|s| s * s).sum();
    (sum / samples.len() as f32).sqrt()
}

/// 是否静音（无样本也算静音）。
pub fn is_silent(samples: &[f32]) -> bool {
    samples.is_empty() || rms(samples) < SILENCE_RMS
}

/// 峰值电平 → 0..=1（-72 dBFS 起算，压低后段便于视觉呈现）。
fn level_from_mag(mag: f32) -> f32 {
    let db = 20.0 * mag.max(1e-6).log10();
    ((db + 72.0) / 72.0).clamp(0.0, 1.0).powf(0.85)
}

/// 对数频段边界（bin 半开区间 `[lo, hi)`）。
pub fn band_edges(bins: usize, sample_rate: u32, bands: usize) -> Vec<(usize, usize)> {
    if bins == 0 || bands == 0 {
        return Vec::new();
    }
    // 极端小窗口下频段数不得超过 bin 数（每段至少 1 个 bin）
    let bands = bands.min(bins);
    let nyquist = (sample_rate as f32 / 2.0).max(1.0);
    let lo_freq = MIN_FREQ.min(nyquist * 0.5);
    let hi_freq = MAX_FREQ.min(nyquist).max(lo_freq * 1.01);
    let mut edges = Vec::with_capacity(bands);
    let mut prev = 0usize;
    for b in 1..=bands {
        let t = b as f32 / bands as f32;
        let freq = lo_freq * (hi_freq / lo_freq).powf(t);
        let hi = ((freq / nyquist) * bins as f32).round() as usize;
        // 保证每个频段至少 1 个 bin，且边界严格单调（为剩余频段预留空间）
        let max_hi = bins.saturating_sub(bands - b);
        let hi = hi.clamp(1, max_hi).max(prev + 1);
        edges.push((prev, hi));
        prev = hi;
    }
    edges
}

/// 时域样本 → 32 频段电平（Hann 窗 + FFT + 对数频段平均）。
pub fn band_levels(samples: &[f32], sample_rate: u32, bands: usize) -> Vec<f32> {
    if bands == 0 {
        return Vec::new();
    }
    if samples.len() < 2 {
        return vec![0.0; bands];
    }
    let n = samples.len().next_power_of_two();
    let window = hann_window(n);
    let mut re = vec![0.0f32; n];
    let mut im = vec![0.0f32; n];
    for (i, s) in samples.iter().enumerate() {
        re[i] = *s * window[i];
    }
    fft(&mut re, &mut im);
    let bins = n / 2;
    let scale = 2.0 / n as f32;
    let mags: Vec<f32> = (0..bins)
        .map(|k| (re[k] * re[k] + im[k] * im[k]).sqrt() * scale)
        .collect();
    band_edges(bins, sample_rate, bands)
        .into_iter()
        .map(|(lo, hi)| {
            let slice = &mags[lo..hi];
            if slice.is_empty() {
                0.0
            } else {
                level_from_mag(slice.iter().sum::<f32>() / slice.len() as f32)
            }
        })
        .collect()
}

/// 帧间平滑：目标高于当前时快速上升，否则缓慢回落。
pub fn smooth_levels(prev: &mut [f32], target: &[f32]) {
    for (cur, t) in prev.iter_mut().zip(target.iter()) {
        let k = if *t > *cur { ATTACK } else { DECAY };
        *cur += (*t - *cur) * k;
    }
}

/// float32 交织样本 → 单声道（多声道取平均）。
pub fn f32_mono(bytes: &[u8], channels: usize) -> Vec<f32> {
    if channels == 0 {
        return Vec::new();
    }
    let frames = bytes.len() / (4 * channels);
    let mut out = Vec::with_capacity(frames);
    for f in 0..frames {
        let mut sum = 0.0f32;
        for ch in 0..channels {
            let off = (f * channels + ch) * 4;
            sum += f32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]]);
        }
        out.push(sum / channels as f32);
    }
    out
}

/// 16 位整型交织样本 → 单声道（多声道取平均）。
pub fn pcm16_mono(bytes: &[u8], channels: usize) -> Vec<f32> {
    if channels == 0 {
        return Vec::new();
    }
    let frames = bytes.len() / (2 * channels);
    let mut out = Vec::with_capacity(frames);
    for f in 0..frames {
        let mut sum = 0.0f32;
        for ch in 0..channels {
            let off = (f * channels + ch) * 2;
            sum += i16::from_le_bytes([bytes[off], bytes[off + 1]]) as f32 / 32768.0;
        }
        out.push(sum / channels as f32);
    }
    out
}

// ---- 全局状态 ----

/// 最近一次快照（spectrum_get 补水）
static LATEST: Mutex<Option<SpectrumSnapshot>> = Mutex::new(None);
/// 订阅引用计数：>0 时采集线程存活
static SUBSCRIBERS: AtomicUsize = AtomicUsize::new(0);
/// 停止标志：计数归零时置位
static STOP: AtomicBool = AtomicBool::new(false);
/// 启停动作互斥（多窗口并发调用串行化）
static LIFECYCLE: Mutex<()> = Mutex::new(());
/// 工作线程句柄
static HANDLE: Mutex<Option<thread::JoinHandle<()>>> = Mutex::new(None);

/// 前端订阅（enabled=true）或退订（false）；返回当前引用计数。
/// 计数 0→1 启动线程；1→0 置停止位并 join（≤1 个节拍）。退订幂等。
pub fn set_subscribed(app: AppHandle, enabled: bool) -> usize {
    let _guard = LIFECYCLE.lock().unwrap();
    if enabled {
        let n = SUBSCRIBERS.fetch_add(1, Ordering::SeqCst) + 1;
        if n == 1 {
            STOP.store(false, Ordering::Relaxed);
            match thread::Builder::new()
                .name("lumina-spectrum".into())
                .spawn(move || spectrum_loop(app))
            {
                Ok(handle) => *HANDLE.lock().unwrap() = Some(handle),
                Err(e) => {
                    log::warn!("spectrum worker spawn failed: {e}");
                    SUBSCRIBERS.fetch_sub(1, Ordering::SeqCst);
                    return 0;
                }
            }
        }
        n
    } else {
        // 读改写合并为一次原子操作并饱和递减（已为 0 时幂等保持 0，不会回绕）；
        // prev 为退订前的计数，n 为退订后的计数。
        let prev = SUBSCRIBERS
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |c| {
                Some(c.saturating_sub(1))
            })
            .unwrap_or(0);
        let n = prev.saturating_sub(1);
        if prev == 1 {
            STOP.store(true, Ordering::Relaxed);
            if let Some(handle) = HANDLE.lock().unwrap().take() {
                let _ = handle.join();
            }
        }
        n
    }
}

/// 采集端点（持有 COM 对象，Drop 时停止播放）
struct Capture {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    channels: usize,
    sample_rate: u32,
    format: SampleFormat,
    /// 单声道样本环形累积（只保留最近 FFT_SIZE*8 个）
    samples: Vec<f32>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum SampleFormat {
    F32,
    I16,
}

/// WAVE_FORMAT_EXTENSIBLE：共享模式 GetMixFormat 在现代 Windows 上的常见返回，
/// 真实采样格式在 SubFormat GUID 中，而非 wFormatTag。
const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
/// KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
const SUBTYPE_IEEE_FLOAT: windows::core::GUID =
    windows::core::GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);
/// KSDATAFORMAT_SUBTYPE_PCM
const SUBTYPE_PCM: windows::core::GUID =
    windows::core::GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);

impl SampleFormat {
    /// 仅支持共享模式常见的 float32 与 16 位 PCM；其他格式静默降级。
    fn from_wave_format(tag: u16, bits: u16) -> Option<Self> {
        match (tag, bits) {
            (3, 32) => Some(Self::F32), // WAVE_FORMAT_IEEE_FLOAT
            (1, 16) => Some(Self::I16), // WAVE_FORMAT_PCM
            _ => None,
        }
    }

    /// 解析 WAVE_FORMAT_EXTENSIBLE 的 SubFormat GUID 与位深。
    fn from_extensible(bits: u16, sub_format: windows::core::GUID) -> Option<Self> {
        if sub_format == SUBTYPE_IEEE_FLOAT {
            (bits == 32).then_some(Self::F32)
        } else if sub_format == SUBTYPE_PCM {
            (bits == 16).then_some(Self::I16)
        } else {
            None
        }
    }
}

impl Capture {
    fn open() -> Result<Self, String> {
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|e| format!("device enumerator: {e}"))?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|e| format!("default endpoint: {e}"))?;
            let client: IAudioClient = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|e| format!("activate audio client: {e}"))?;

            let fmt_ptr = client
                .GetMixFormat()
                .map_err(|e| format!("mix format: {e}"))?;
            let fmt = *fmt_ptr;
            let tag = fmt.wFormatTag;
            let bits = fmt.wBitsPerSample;
            let channels = fmt.nChannels as usize;
            let sample_rate = fmt.nSamplesPerSec;
            let has_ext = fmt.cbSize >= 22;
            let format = if tag == WAVE_FORMAT_EXTENSIBLE && has_ext {
                let ext = std::ptr::read_unaligned(fmt_ptr.cast::<WAVEFORMATEXTENSIBLE>());
                SampleFormat::from_extensible(bits, ext.SubFormat)
            } else {
                SampleFormat::from_wave_format(tag, bits)
            };
            // 100ms 共享缓冲；LOOPBACK 抓取默认渲染端点的混音输出
            let init = client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK,
                1_000_000,
                0,
                fmt_ptr,
                None,
            );
            CoTaskMemFree(Some(fmt_ptr.cast()));
            init.map_err(|e| format!("initialize client: {e}"))?;

            let format = format.ok_or_else(|| {
                format!(
                    "unsupported mix format: tag=0x{tag:04X} bits={bits} channels={channels}",
                )
            })?;
            let capture: IAudioCaptureClient = client
                .GetService()
                .map_err(|e| format!("capture service: {e}"))?;
            client.Start().map_err(|e| format!("start client: {e}"))?;
            Ok(Self {
                client,
                capture,
                channels: channels.max(1),
                sample_rate: sample_rate.max(8_000),
                format,
                samples: Vec::with_capacity(FFT_SIZE * 2),
            })
        }
    }

    /// 读取当前可用的全部包；返回是否有真实（非静音标记）数据。
    fn drain(&mut self) -> bool {
        let mut got_signal = false;
        loop {
            let next = unsafe { self.capture.GetNextPacketSize() }.unwrap_or(0);
            if next == 0 {
                break;
            }
            let mut ptr: *mut u8 = std::ptr::null_mut();
            let mut frames = 0u32;
            let mut flags = 0u32;
            if unsafe {
                self.capture
                    .GetBuffer(&mut ptr, &mut frames, &mut flags, None, None)
            }
            .is_err()
            {
                break;
            }
            let silent = flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0 || ptr.is_null();
            if silent || frames == 0 {
                // 静音包按 0 计入，保证频谱随时间自然回落
                self.samples
                    .extend(std::iter::repeat_n(0.0f32, frames as usize * self.channels));
            } else {
                let bytes = frames as usize
                    * self.channels
                    * match self.format {
                        SampleFormat::F32 => 4,
                        SampleFormat::I16 => 2,
                    };
                let data = unsafe { std::slice::from_raw_parts(ptr, bytes) };
                let mono = match self.format {
                    SampleFormat::F32 => f32_mono(data, self.channels),
                    SampleFormat::I16 => pcm16_mono(data, self.channels),
                };
                self.samples.extend_from_slice(&mono);
                got_signal = true;
            }
            let _ = unsafe { self.capture.ReleaseBuffer(frames) };
            if self.samples.len() > MAX_BUFFERED {
                let cut = self.samples.len() - FFT_SIZE;
                self.samples.drain(0..cut);
            }
        }
        got_signal
    }

    /// 最近一个 FFT 窗口的频段电平。
    fn levels(&self) -> Vec<f32> {
        let start = self.samples.len().saturating_sub(FFT_SIZE);
        band_levels(&self.samples[start..], self.sample_rate, BAND_COUNT)
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        let _ = unsafe { self.client.Stop() };
    }
}

/// 工作线程主循环：50ms 节拍读包 → FFT → 广播；失败静默重试。
fn spectrum_loop(app: AppHandle) {
    unsafe {
        if let Err(e) = CoInitializeEx(None, COINIT_MULTITHREADED).ok() {
            log::warn!("spectrum CoInitializeEx failed: {e}");
        }
    }
    let mut capture: Option<Capture> = None;
    let mut levels = vec![0.0f32; BAND_COUNT];
    let mut retry_at = Instant::now();
    let mut logged = false;
    let mut last_emitted: Option<SpectrumSnapshot> = None;

    while !STOP.load(Ordering::Relaxed) {
        if capture.is_none() && Instant::now() >= retry_at {
            match Capture::open() {
                Ok(c) => {
                    capture = Some(c);
                    logged = false;
                }
                Err(e) => {
                    if !logged {
                        log::warn!("spectrum capture unavailable: {e}");
                        logged = true;
                    }
                    retry_at = Instant::now() + Duration::from_millis(RETRY_MS);
                }
            }
        }

        let snapshot = match capture.as_mut() {
            Some(c) => {
                let got_signal = c.drain();
                let target = c.levels();
                let silent = !got_signal
                    || is_silent(&c.samples[c.samples.len().saturating_sub(FFT_SIZE)..]);
                let target = if silent {
                    vec![0.0f32; BAND_COUNT]
                } else {
                    target
                };
                smooth_levels(&mut levels, &target);
                SpectrumSnapshot {
                    has_source: true,
                    silent,
                    bands: BAND_COUNT,
                    levels: levels.clone(),
                }
            }
            None => {
                levels.fill(0.0);
                SpectrumSnapshot::empty()
            }
        };

        // 静音/无源时电平收稳后不再重复广播，避免空转唤醒前端
        if last_emitted.as_ref() != Some(&snapshot) {
            *LATEST.lock().unwrap() = Some(snapshot.clone());
            if let Err(e) = app.emit(SPECTRUM_CHANGED, &snapshot) {
                log::warn!("spectrum-changed emit failed: {e}");
            }
            last_emitted = Some(snapshot);
        }
        thread::sleep(Duration::from_millis(INTERVAL_MS));
    }

    // 显式停止采集（Drop 亦会兜底）
    drop(capture);
    unsafe { CoUninitialize() };
}

/// 供前端补水：当前快照（未采集过时返回空快照）。
fn current_snapshot() -> SpectrumSnapshot {
    LATEST
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_else(SpectrumSnapshot::empty)
}

// ---- Tauri 命令 ----

#[tauri::command]
pub fn spectrum_get() -> SpectrumSnapshot {
    current_snapshot()
}

#[tauri::command]
pub fn spectrum_subscribe(app: AppHandle, enabled: bool) -> usize {
    set_subscribed(app, enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(freq: f32, sample_rate: u32, n: usize) -> Vec<f32> {
        (0..n)
            .map(|i| (2.0 * PI * freq * i as f32 / sample_rate as f32).sin() * 0.5)
            .collect()
    }

    #[test]
    fn hann_window_edges_are_zero_and_center_is_peak() {
        let w = hann_window(64);
        assert!(w[0] < 1e-6);
        assert!(w[63] < 1e-6);
        assert!(w[32] > 0.99);
    }

    #[test]
    fn fft_finds_single_tone_bin() {
        let n = 64usize;
        let mut re: Vec<f32> = (0..n)
            .map(|i| (2.0 * PI * 10.0 * i as f32 / n as f32).cos())
            .collect();
        let mut im = vec![0.0f32; n];
        fft(&mut re, &mut im);
        let mags: Vec<f32> = (0..n / 2)
            .map(|k| (re[k] * re[k] + im[k] * im[k]).sqrt())
            .collect();
        let peak = mags
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .map(|(i, _)| i)
            .unwrap();
        assert_eq!(peak, 10);
    }

    #[test]
    fn silence_detection_and_empty_samples() {
        assert!(is_silent(&[]));
        assert!(is_silent(&vec![0.0; 256]));
        assert!(is_silent(
            &sine(1000.0, 48_000, 256)
                .iter()
                .map(|s| s * 0.001)
                .collect::<Vec<_>>()
        ));
        assert!(!is_silent(&sine(1000.0, 48_000, 256)));
    }

    #[test]
    fn band_edges_are_monotonic_and_bounded() {
        let edges = band_edges(512, 48_000, BAND_COUNT);
        assert_eq!(edges.len(), BAND_COUNT);
        let mut last = 0usize;
        for (lo, hi) in edges {
            assert!(lo >= last);
            assert!(hi > lo);
            assert!(hi <= 512);
            last = hi;
        }
    }

    #[test]
    fn band_levels_peak_on_tone_and_zero_on_silence() {
        let sr = 48_000;
        let tone = sine(1_000.0, sr, FFT_SIZE);
        let levels = band_levels(&tone, sr, BAND_COUNT);
        assert_eq!(levels.len(), BAND_COUNT);
        assert!(levels.iter().any(|v| *v > 0.4));

        let quiet = band_levels(&vec![0.0; FFT_SIZE], sr, BAND_COUNT);
        assert!(quiet.iter().all(|v| *v < 0.01));
    }

    #[test]
    fn smoothing_rises_faster_than_it_falls() {
        let mut prev = vec![0.0f32; 2];
        smooth_levels(&mut prev, &[1.0, 1.0]);
        assert!(prev[0] > 0.5);
        let mut prev = vec![1.0f32; 2];
        smooth_levels(&mut prev, &[0.0, 0.0]);
        assert!(prev[0] > 0.7);
    }

    #[test]
    fn pcm_conversion_mixes_channels_to_mono() {
        // float32 立体声：[0.5, -0.25] → 0.125
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&0.5f32.to_le_bytes());
        bytes.extend_from_slice(&(-0.25f32).to_le_bytes());
        let mono = f32_mono(&bytes, 2);
        assert_eq!(mono.len(), 1);
        assert!((mono[0] - 0.125).abs() < 1e-6);

        // 16 位单声道：[16384, -32768] → [0.5, -1.0]
        let mut pcm = Vec::new();
        pcm.extend_from_slice(&16384i16.to_le_bytes());
        pcm.extend_from_slice(&(-32768i16).to_le_bytes());
        let mono = pcm16_mono(&pcm, 1);
        assert_eq!(mono.len(), 2);
        assert!((mono[0] - 0.5).abs() < 1e-6);
        assert!((mono[1] + 1.0).abs() < 1e-6);
    }

    #[test]
    fn empty_snapshot_has_zero_levels() {
        let s = SpectrumSnapshot::empty();
        assert!(!s.has_source);
        assert!(s.silent);
        assert_eq!(s.bands, BAND_COUNT);
        assert_eq!(s.levels.len(), BAND_COUNT);
        assert!(s.levels.iter().all(|v| *v == 0.0));
    }

    #[test]
    fn extensible_subformat_resolves_sample_format() {
        assert_eq!(
            SampleFormat::from_extensible(32, SUBTYPE_IEEE_FLOAT),
            Some(SampleFormat::F32)
        );
        assert_eq!(
            SampleFormat::from_extensible(16, SUBTYPE_PCM),
            Some(SampleFormat::I16)
        );
        // 位深与子格式不匹配、未知子格式均降级为 None
        assert_eq!(SampleFormat::from_extensible(16, SUBTYPE_IEEE_FLOAT), None);
        assert_eq!(SampleFormat::from_extensible(32, SUBTYPE_PCM), None);
        assert_eq!(
            SampleFormat::from_extensible(32, windows::core::GUID::from_u128(0)),
            None
        );
        // 旧式非 extensible 标签仍走原路径
        assert_eq!(SampleFormat::from_wave_format(3, 32), Some(SampleFormat::F32));
        assert_eq!(SampleFormat::from_wave_format(1, 16), Some(SampleFormat::I16));
    }
}
