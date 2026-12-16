//! 天气服务（weather.json 为唯一数据源）。
//!
//! 数据源：Open-Meteo 主源（CC BY 4.0，免密钥）+ wttr.in 备用。
//! 隐私：只保存用户选择的城市名称与经纬度；不启用 IP 自动定位，不写日志。
//! 策略：成功结果缓存 30 分钟；失败按 1/5/15/60 分钟指数退避；手动刷新可立即重试。
//!
//! 独立新增文件，不改动 settings.json 的 schema；写入走 Rust 单写者 + 原子写。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::persistence::{
    atomic_write, default_schema_version, load_with_fallback, with_config_write,
    CURRENT_SCHEMA_VERSION,
};

/// 天气配置/缓存变更广播（Rust → 所有窗口）
pub const WEATHER_CHANGED: &str = "lumina://weather-changed";

/// 成功缓存有效期（秒）：正常刷新频率不低于 30 分钟一次
pub const CACHE_TTL_SECS: i64 = 30 * 60;

/// 失败退避序列（秒）：1 / 5 / 15 / 60 分钟后重试
pub const BACKOFF_SECS: [i64; 4] = [60, 300, 900, 3600];

/// HTTP 超时（毫秒）：超时即降级到缓存/备用源，避免长挂起
const HTTP_TIMEOUT_MS: u32 = 8000;

const GEOCODING_URL: &str = "https://geocoding-api.open-meteo.com/v1/search";
const OPEN_METEO_URL: &str = "https://api.open-meteo.com/v1/forecast";

/// 城市位置（只存本地；经纬度为 Open-Meteo 地理编码结果）
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct WeatherLocation {
    pub name: String,
    pub latitude: f64,
    pub longitude: f64,
    #[serde(default)]
    pub country: String,
    #[serde(default)]
    pub admin1: String,
    #[serde(default)]
    pub timezone: String,
}

/// 当前天气摘要
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WeatherCurrent {
    pub temp_c: f64,
    /// WMO 天气代码（wttr.in 备用源已换算）
    pub code: i32,
    #[serde(default)]
    pub is_day: bool,
    #[serde(default)]
    pub humidity: u32,
    #[serde(default)]
    pub wind_kph: f64,
    #[serde(default)]
    pub high_c: f64,
    #[serde(default)]
    pub low_c: f64,
    /// 备用源可能直接给出文字描述；空串时前端按天气代码映射
    #[serde(default)]
    pub description: String,
}

/// 单日趋势
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WeatherDay {
    /// YYYY-MM-DD
    pub date: String,
    pub code: i32,
    pub high_c: f64,
    pub low_c: f64,
    #[serde(default)]
    pub precip_prob: u32,
}

/// 天气缓存（v1）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WeatherCache {
    /// 成功获取时间（Unix 秒）
    pub fetched_at: i64,
    /// 有效期截止（Unix 秒）
    pub expires_at: i64,
    /// open-meteo / wttr.in
    pub source: String,
    pub current: WeatherCurrent,
    pub daily: Vec<WeatherDay>,
}

/// weather.json 持久化数据
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WeatherStore {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub location: Option<WeatherLocation>,
    #[serde(default)]
    pub cache: Option<WeatherCache>,
    /// 连续失败次数（成功后归零）
    #[serde(default)]
    pub failure_count: u32,
    #[serde(default)]
    pub last_attempt_at: i64,
    /// 下次允许自动重试的时间（Unix 秒；0 = 立即可试）
    #[serde(default)]
    pub next_retry_at: i64,
}

impl Default for WeatherStore {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            location: None,
            cache: None,
            failure_count: 0,
            last_attempt_at: 0,
            next_retry_at: 0,
        }
    }
}

/// 返回给前端的快照
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WeatherSnapshot {
    pub location: Option<WeatherLocation>,
    pub cache: Option<WeatherCache>,
    pub failure_count: u32,
    pub next_retry_at: i64,
    /// 缓存已过期（离线降级展示时标注更新时间）
    pub stale: bool,
}

/// 刷新结果：即使失败也返回缓存快照，前端可继续展示旧数据
#[derive(Debug, Clone, Serialize)]
pub struct WeatherRefreshResult {
    pub snapshot: WeatherSnapshot,
    pub refreshed: bool,
    pub error: Option<String>,
}

/// 地理编码候选
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CityHit {
    pub id: i64,
    pub name: String,
    #[serde(default)]
    pub country: String,
    #[serde(default)]
    pub admin1: String,
    pub latitude: f64,
    pub longitude: f64,
    #[serde(default)]
    pub timezone: String,
}

fn now_unix() -> i64 {
    time::OffsetDateTime::now_utc().unix_timestamp()
}

fn empty_snapshot() -> WeatherSnapshot {
    WeatherSnapshot {
        location: None,
        cache: None,
        failure_count: 0,
        next_retry_at: 0,
        stale: false,
    }
}

/// 纯函数：缓存过期判定（无缓存视为过期）
pub(crate) fn cache_is_fresh(cache: Option<&WeatherCache>, now: i64) -> bool {
    cache.map(|c| now < c.expires_at).unwrap_or(false)
}

/// 纯函数：是否应发起网络请求（手动刷新 force 可绕过缓存与退避）
pub(crate) fn should_fetch(store: &WeatherStore, now: i64, force: bool) -> bool {
    if force {
        return true;
    }
    if cache_is_fresh(store.cache.as_ref(), now) {
        return false;
    }
    store.next_retry_at <= now
}

/// 纯函数：失败次数 → 退避秒数（1/5/15/60 分钟，之后保持 60 分钟）
pub(crate) fn backoff_secs(failure_count: u32) -> i64 {
    if failure_count == 0 {
        return 0;
    }
    let idx = (failure_count as usize - 1).min(BACKOFF_SECS.len() - 1);
    BACKOFF_SECS[idx]
}

/// 纯函数：位置校验与归一化；名称空白或坐标非法时返回 None。
pub(crate) fn normalize_location(mut loc: WeatherLocation) -> Option<WeatherLocation> {
    loc.name = loc.name.trim().chars().take(64).collect();
    if loc.name.is_empty()
        || !loc.latitude.is_finite()
        || !loc.longitude.is_finite()
        || !(-90.0..=90.0).contains(&loc.latitude)
        || !(-180.0..=180.0).contains(&loc.longitude)
    {
        return None;
    }
    loc.country = loc.country.trim().chars().take(64).collect();
    loc.admin1 = loc.admin1.trim().chars().take(64).collect();
    loc.timezone = loc.timezone.trim().chars().take(64).collect();
    Some(loc)
}

/// 纯函数：构造快照
pub(crate) fn snapshot_of(store: &WeatherStore, now: i64) -> WeatherSnapshot {
    WeatherSnapshot {
        location: store.location.clone(),
        stale: store
            .cache
            .as_ref()
            .map(|c| now >= c.expires_at)
            .unwrap_or(false),
        cache: store.cache.clone(),
        failure_count: store.failure_count,
        next_retry_at: store.next_retry_at,
    }
}

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("weather.json"))
        .map_err(|e| e.to_string())
}

/// 纯函数：读取指定路径；文件缺失或主/备均损坏时返回默认值。
pub(crate) fn load_store_at(path: &Path) -> WeatherStore {
    load_with_fallback::<_, WeatherStore>(path)
        .map(|mut s| {
            if s.schema_version == 0 {
                s.schema_version = 1;
            }
            s
        })
        .unwrap_or_default()
}

/// 纯函数：原子写入指定路径，并统一 schema 版本。
pub(crate) fn save_store_at(path: &Path, store: &WeatherStore) -> Result<(), String> {
    let mut next = store.clone();
    next.schema_version = CURRENT_SCHEMA_VERSION;
    atomic_write(path, &next).map_err(|e| e.to_string())
}

// ---- 响应解析（纯函数，便于单测） ----

/// 读取 JSON 数值字段（兼容数字与数字字符串，wttr.in 全为字符串）
fn num_field(v: &serde_json::Value, key: &str) -> Option<f64> {
    let field = v.get(key)?;
    if let Some(n) = field.as_f64() {
        return Some(n);
    }
    field.as_str().and_then(|s| s.trim().parse::<f64>().ok())
}

fn arr_f64(v: &serde_json::Value, key: &str) -> Vec<f64> {
    v.get(key)
        .and_then(|x| x.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_f64()).collect())
        .unwrap_or_default()
}

fn arr_i32(v: &serde_json::Value, key: &str) -> Vec<i32> {
    v.get(key)
        .and_then(|x| x.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_i64())
                .map(|n| n as i32)
                .collect()
        })
        .unwrap_or_default()
}

fn arr_str(v: &serde_json::Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(|x| x.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str())
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default()
}

/// 解析 Open-Meteo forecast 响应
pub(crate) fn parse_open_meteo(raw: &str, now: i64) -> Result<WeatherCache, String> {
    let v: serde_json::Value =
        serde_json::from_str(raw).map_err(|e| format!("天气响应解析失败: {e}"))?;
    let cur = v.get("current").ok_or("天气响应缺少 current")?;
    let temp = num_field(cur, "temperature_2m").ok_or("天气响应缺少当前温度")?;
    let code = num_field(cur, "weather_code").unwrap_or(3.0) as i32;
    let humidity = num_field(cur, "relative_humidity_2m").unwrap_or(0.0);
    let wind = num_field(cur, "wind_speed_10m").unwrap_or(0.0);
    let is_day = num_field(cur, "is_day").unwrap_or(1.0) != 0.0;

    let daily = v.get("daily").ok_or("天气响应缺少 daily")?;
    let dates = arr_str(daily, "time");
    let codes = arr_i32(daily, "weather_code");
    let highs = arr_f64(daily, "temperature_2m_max");
    let lows = arr_f64(daily, "temperature_2m_min");
    let precip = arr_f64(daily, "precipitation_probability_max");

    let n = dates
        .len()
        .min(codes.len())
        .min(highs.len())
        .min(lows.len());
    if n == 0 {
        return Err("天气响应缺少逐日数据".into());
    }
    let days: Vec<WeatherDay> = (0..n)
        .map(|i| WeatherDay {
            date: dates[i].clone(),
            code: codes[i],
            high_c: highs[i],
            low_c: lows[i],
            precip_prob: precip.get(i).copied().unwrap_or(0.0).round() as u32,
        })
        .collect();

    Ok(WeatherCache {
        fetched_at: now,
        expires_at: now + CACHE_TTL_SECS,
        source: "open-meteo".into(),
        current: WeatherCurrent {
            temp_c: temp,
            code,
            is_day,
            humidity: humidity.round() as u32,
            wind_kph: wind,
            high_c: days[0].high_c,
            low_c: days[0].low_c,
            description: String::new(),
        },
        daily: days,
    })
}

/// WWO（wttr.in）→ WMO 天气代码的近似映射；仅用于备用源展示
pub(crate) fn wwo_to_wmo(code: u32) -> i32 {
    match code {
        113 => 0,                          // 晴
        116 => 2,                          // 多云
        119 | 122 => 3,                    // 阴
        143 | 248 | 260 => 45,             // 雾
        176 | 263 | 266 | 293 | 296 => 61, // 小/中雨
        299 | 302 => 63,
        305 | 308 | 356 | 359 => 65,                         // 大雨/暴雨
        200 | 386 | 389 => 95,                               // 雷阵雨
        311 | 314 | 317 | 320 | 362 | 365 | 374 | 377 => 66, // 冻雨
        179 | 182 | 185 | 281 | 284 => 66,
        323 | 326 | 329 | 332 | 335 | 338 => 71, // 雪
        368 | 371 | 227 | 230 => 73,             // 阵雪/吹雪
        350 => 77,                               // 冰粒
        353 => 80,                               // 阵雨
        392 | 395 => 73,
        _ => 3,
    }
}

/// 解析 wttr.in ?format=j1 响应（备用源）
pub(crate) fn parse_wttr(raw: &str, now: i64) -> Result<WeatherCache, String> {
    let v: serde_json::Value =
        serde_json::from_str(raw).map_err(|e| format!("备用天气响应解析失败: {e}"))?;
    let cc = v
        .get("current_condition")
        .and_then(|x| x.as_array())
        .and_then(|a| a.first())
        .ok_or("备用天气响应缺少 current_condition")?;
    let temp = num_field(cc, "temp_C").ok_or("备用天气响应缺少温度")?;
    let humidity = num_field(cc, "humidity").unwrap_or(0.0);
    let wind = num_field(cc, "windspeedKmph").unwrap_or(0.0);
    let code = num_field(cc, "weatherCode")
        .map(|c| wwo_to_wmo(c as u32))
        .unwrap_or(3);
    let description = cc
        .get("weatherDesc")
        .and_then(|x| x.as_array())
        .and_then(|a| a.first())
        .and_then(|o| o.get("value"))
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();

    let raw_days = v
        .get("weather")
        .and_then(|x| x.as_array())
        .cloned()
        .unwrap_or_default();
    let mut days = Vec::new();
    for d in raw_days.iter().take(7) {
        let date = d.get("date").and_then(|x| x.as_str()).unwrap_or("");
        if date.is_empty() {
            continue;
        }
        let hourly = d
            .get("hourly")
            .and_then(|x| x.as_array())
            .and_then(|a| a.first());
        let day_code = hourly
            .and_then(|h| num_field(h, "weatherCode"))
            .map(|c| wwo_to_wmo(c as u32))
            .unwrap_or(3);
        let precip = hourly
            .and_then(|h| num_field(h, "chanceofrain"))
            .unwrap_or(0.0);
        days.push(WeatherDay {
            date: date.to_string(),
            code: day_code,
            high_c: num_field(d, "maxtempC").unwrap_or(0.0),
            low_c: num_field(d, "mintempC").unwrap_or(0.0),
            precip_prob: precip.round() as u32,
        });
    }
    if days.is_empty() {
        return Err("备用天气响应缺少逐日数据".into());
    }

    Ok(WeatherCache {
        fetched_at: now,
        expires_at: now + CACHE_TTL_SECS,
        source: "wttr.in".into(),
        current: WeatherCurrent {
            temp_c: temp,
            code,
            is_day: true,
            humidity: humidity.round() as u32,
            wind_kph: wind,
            high_c: days[0].high_c,
            low_c: days[0].low_c,
            description,
        },
        daily: days,
    })
}

// ---- HTTP 抓取（WinINet；不引入第三方 HTTP 依赖） ----

/// 响应体上限（防御异常大响应；wttr.in j1 约 40KB）
const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

/// WinINet 句柄守卫：离开作用域自动关闭，避免错误路径泄漏。
struct InternetHandle(*mut std::ffi::c_void);

impl Drop for InternetHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = windows::Win32::Networking::WinInet::InternetCloseHandle(self.0);
            }
        }
    }
}

/// 同步 GET（WinINet）。调用方必须在阻塞线程（spawn_blocking）执行。
fn http_get(url: &str) -> Result<String, String> {
    use windows::core::{Error, PCWSTR};
    use windows::Win32::Networking::WinInet::{
        HttpQueryInfoW, InternetOpenUrlW, InternetOpenW, InternetReadFile, InternetSetOptionW,
        HTTP_QUERY_FLAG_NUMBER, HTTP_QUERY_STATUS_CODE, INTERNET_FLAG_NO_CACHE_WRITE,
        INTERNET_FLAG_RELOAD, INTERNET_FLAG_SECURE, INTERNET_OPEN_TYPE_PRECONFIG,
        INTERNET_OPTION_CONNECT_TIMEOUT, INTERNET_OPTION_RECEIVE_TIMEOUT,
        INTERNET_OPTION_SEND_TIMEOUT,
    };

    let wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();

    unsafe {
        let session = InternetOpenW(
            windows::core::w!("LuminaDesk/0.1 (+https://github.com/chunlong1115/LuminaDesk)"),
            INTERNET_OPEN_TYPE_PRECONFIG.0,
            PCWSTR::null(),
            PCWSTR::null(),
            0,
        );
        if session.is_null() {
            return Err(format!(
                "网络会话创建失败: {}",
                Error::from_win32().message()
            ));
        }
        let session = InternetHandle(session);

        let timeout = HTTP_TIMEOUT_MS;
        for option in [
            INTERNET_OPTION_CONNECT_TIMEOUT,
            INTERNET_OPTION_SEND_TIMEOUT,
            INTERNET_OPTION_RECEIVE_TIMEOUT,
        ] {
            let _ = InternetSetOptionW(
                Some(session.0),
                option,
                Some(&timeout as *const u32 as *const std::ffi::c_void),
                std::mem::size_of::<u32>() as u32,
            );
        }

        let request = InternetOpenUrlW(
            session.0,
            PCWSTR(wide.as_ptr()),
            None,
            INTERNET_FLAG_SECURE | INTERNET_FLAG_RELOAD | INTERNET_FLAG_NO_CACHE_WRITE,
            Some(0),
        );
        if request.is_null() {
            return Err(format!("网络请求失败: {}", Error::from_win32().message()));
        }
        let request = InternetHandle(request);

        let mut status: u32 = 0;
        let mut status_len = std::mem::size_of::<u32>() as u32;
        let _ = HttpQueryInfoW(
            request.0,
            HTTP_QUERY_STATUS_CODE | HTTP_QUERY_FLAG_NUMBER,
            Some(&mut status as *mut u32 as *mut std::ffi::c_void),
            &mut status_len,
            None,
        );
        if status != 0 && !(200..300).contains(&status) {
            return Err(format!("HTTP {status}"));
        }

        let mut body: Vec<u8> = Vec::new();
        let mut chunk = vec![0u8; 16 * 1024];
        loop {
            let mut read: u32 = 0;
            InternetReadFile(
                request.0,
                chunk.as_mut_ptr() as *mut std::ffi::c_void,
                chunk.len() as u32,
                &mut read,
            )
            .map_err(|e| format!("读取响应失败: {}", e.message()))?;
            if read == 0 {
                break;
            }
            body.extend_from_slice(&chunk[..read as usize]);
            if body.len() > MAX_RESPONSE_BYTES {
                return Err("响应体过大".into());
            }
        }
        Ok(String::from_utf8_lossy(&body).into_owned())
    }
}

fn fetch_open_meteo(loc: &WeatherLocation, now: i64) -> Result<WeatherCache, String> {
    let lat = format!("{:.4}", loc.latitude);
    let lon = format!("{:.4}", loc.longitude);
    let url = format!(
        "{OPEN_METEO_URL}?latitude={lat}&longitude={lon}\
         &current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,is_day\
         &daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max\
         &timezone=auto&forecast_days=7"
    );
    let text = http_get(&url).map_err(|e| format!("Open-Meteo 请求失败: {e}"))?;
    parse_open_meteo(&text, now)
}

fn fetch_wttr(loc: &WeatherLocation, now: i64) -> Result<WeatherCache, String> {
    let url = format!(
        "https://wttr.in/{:.4},{:.4}?format=j1",
        loc.latitude, loc.longitude
    );
    let text = http_get(&url).map_err(|e| format!("wttr.in 请求失败: {e}"))?;
    parse_wttr(&text, now)
}

/// 主源失败时自动降级到备用源。
fn fetch_weather(loc: &WeatherLocation) -> Result<WeatherCache, String> {
    let now = now_unix();
    match fetch_open_meteo(loc, now) {
        Ok(cache) => Ok(cache),
        Err(primary) => {
            log::warn!("open-meteo failed, trying wttr.in: {primary}");
            fetch_wttr(loc, now).map_err(|fallback| format!("{primary}; 备用源失败: {fallback}"))
        }
    }
}

// ---- 命令 ----

/// 读取天气快照（不发起网络请求）。
#[tauri::command]
pub fn weather_get(app: AppHandle) -> WeatherSnapshot {
    match store_path(&app) {
        Ok(p) => snapshot_of(&load_store_at(&p), now_unix()),
        Err(_) => empty_snapshot(),
    }
}

/// 纯函数：查询参数百分号编码（中文城市名等非 ASCII 字符必须转义）
pub(crate) fn encode_query(raw: &str) -> String {
    let mut out = String::new();
    for b in raw.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// 城市搜索（Open-Meteo 地理编码；免密钥）。空查询返回空列表。
#[tauri::command]
pub async fn weather_search_city(query: String) -> Result<Vec<CityHit>, String> {
    let q = query.trim().to_string();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let url = format!(
        "{GEOCODING_URL}?name={}&count=8&language=zh&format=json",
        encode_query(&q)
    );
    let text = tauri::async_runtime::spawn_blocking(move || http_get(&url))
        .await
        .map_err(|e| format!("城市搜索任务失败: {e}"))??;
    let v: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("城市搜索结果解析失败: {e}"))?;
    let results = v
        .get("results")
        .and_then(|x| x.as_array())
        .cloned()
        .unwrap_or_default();
    let hits: Vec<CityHit> = results
        .iter()
        .filter_map(|r| {
            Some(CityHit {
                id: r.get("id")?.as_i64().unwrap_or(0),
                name: r.get("name")?.as_str()?.to_string(),
                country: r
                    .get("country")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string(),
                admin1: r
                    .get("admin1")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string(),
                latitude: r.get("latitude")?.as_f64()?,
                longitude: r.get("longitude")?.as_f64()?,
                timezone: r
                    .get("timezone")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string(),
            })
        })
        .collect();
    Ok(hits)
}

/// 保存城市：清空旧缓存并重置退避（随后由前端触发一次刷新）。
#[tauri::command]
pub fn weather_set_location(
    app: AppHandle,
    location: WeatherLocation,
) -> Result<WeatherSnapshot, String> {
    let loc = normalize_location(location).ok_or("城市信息不完整")?;
    let path = store_path(&app)?;
    let snap = with_config_write(|| {
        let mut store = load_store_at(&path);
        store.location = Some(loc);
        store.cache = None;
        store.failure_count = 0;
        store.last_attempt_at = 0;
        store.next_retry_at = 0;
        save_store_at(&path, &store)?;
        Ok(snapshot_of(&store, now_unix()))
    })?;
    let _ = app.emit(WEATHER_CHANGED, &snap);
    Ok(snap)
}

/// 刷新天气。`force=false` 时命中缓存或处于退避期直接返回快照、不发请求；
/// `force=true` 为手动刷新，可立即重试。失败保留旧缓存并累加退避。
#[tauri::command]
pub async fn weather_refresh(app: AppHandle, force: bool) -> WeatherRefreshResult {
    let path = match store_path(&app) {
        Ok(p) => p,
        Err(e) => {
            return WeatherRefreshResult {
                snapshot: empty_snapshot(),
                refreshed: false,
                error: Some(e),
            }
        }
    };
    let store = load_store_at(&path);
    let now = now_unix();
    if !should_fetch(&store, now, force) {
        return WeatherRefreshResult {
            snapshot: snapshot_of(&store, now),
            refreshed: false,
            error: None,
        };
    }
    let location = match store.location.clone() {
        Some(l) => l,
        None => {
            return WeatherRefreshResult {
                snapshot: snapshot_of(&store, now),
                refreshed: false,
                error: Some("尚未设置城市".into()),
            }
        }
    };

    // 网络请求走阻塞线程池，避免占用异步运行时线程
    let fetch_location = location.clone();
    let fetched = tauri::async_runtime::spawn_blocking(move || fetch_weather(&fetch_location))
        .await
        .unwrap_or_else(|e| Err(format!("网络任务失败: {e}")));

    match fetched {
        Ok(cache) => {
            let result = with_config_write(|| {
                let mut s = load_store_at(&path);
                s.location = Some(location.clone());
                s.cache = Some(cache.clone());
                s.failure_count = 0;
                s.last_attempt_at = now_unix();
                s.next_retry_at = 0;
                save_store_at(&path, &s)?;
                Ok(snapshot_of(&s, now_unix()))
            });
            match result {
                Ok(snapshot) => {
                    let _ = app.emit(WEATHER_CHANGED, &snapshot);
                    WeatherRefreshResult {
                        snapshot,
                        refreshed: true,
                        error: None,
                    }
                }
                Err(e) => WeatherRefreshResult {
                    snapshot: snapshot_of(&load_store_at(&path), now_unix()),
                    refreshed: false,
                    error: Some(e),
                },
            }
        }
        Err(err) => {
            let snapshot = with_config_write(|| {
                let mut s = load_store_at(&path);
                s.failure_count = s.failure_count.saturating_add(1);
                s.last_attempt_at = now_unix();
                s.next_retry_at = now_unix() + backoff_secs(s.failure_count);
                save_store_at(&path, &s)?;
                Ok(snapshot_of(&s, now_unix()))
            })
            .unwrap_or_else(|_| snapshot_of(&load_store_at(&path), now_unix()));
            let _ = app.emit(WEATHER_CHANGED, &snapshot);
            WeatherRefreshResult {
                snapshot,
                refreshed: false,
                error: Some(err),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU32, Ordering};

    static SEQ: AtomicU32 = AtomicU32::new(0);

    fn unique_dir(name: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        let d = std::env::temp_dir().join(format!("lumina-weather-{name}-{n}"));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn loc() -> WeatherLocation {
        WeatherLocation {
            name: "北京".into(),
            latitude: 39.9042,
            longitude: 116.4074,
            country: "中国".into(),
            admin1: "北京市".into(),
            timezone: "Asia/Shanghai".into(),
        }
    }

    fn cache(expires_at: i64) -> WeatherCache {
        WeatherCache {
            fetched_at: 1000,
            expires_at,
            source: "open-meteo".into(),
            current: WeatherCurrent {
                temp_c: 7.7,
                code: 0,
                is_day: true,
                humidity: 43,
                wind_kph: 6.0,
                high_c: 9.0,
                low_c: 2.0,
                description: String::new(),
            },
            daily: vec![WeatherDay {
                date: "2026-12-08".into(),
                code: 0,
                high_c: 9.0,
                low_c: 2.0,
                precip_prob: 10,
            }],
        }
    }

    #[test]
    fn encode_query_escapes_non_ascii() {
        assert_eq!(encode_query("北京"), "%E5%8C%97%E4%BA%AC");
        assert_eq!(encode_query("New York"), "New%20York");
        assert_eq!(encode_query("a-b_c.d~"), "a-b_c.d~");
        assert_eq!(encode_query("上海?"), "%E4%B8%8A%E6%B5%B7%3F");
    }

    #[test]
    fn backoff_schedule() {
        assert_eq!(backoff_secs(0), 0);
        assert_eq!(backoff_secs(1), 60);
        assert_eq!(backoff_secs(2), 300);
        assert_eq!(backoff_secs(3), 900);
        assert_eq!(backoff_secs(4), 3600);
        assert_eq!(backoff_secs(99), 3600);
    }

    #[test]
    fn should_fetch_respects_cache_and_backoff() {
        let now = 1000;
        let mut store = WeatherStore {
            cache: Some(cache(now + 10)),
            ..WeatherStore::default()
        };
        assert!(!should_fetch(&store, now, false));
        assert!(should_fetch(&store, now, true));

        // 缓存过期但处于退避期
        store.cache = Some(cache(now - 10));
        store.next_retry_at = now + 60;
        assert!(!should_fetch(&store, now, false));
        // 退避到期
        assert!(should_fetch(&store, now + 61, false));
        // 手动刷新绕过退避
        assert!(should_fetch(&store, now, true));
    }

    #[test]
    fn snapshot_marks_stale_cache() {
        let store = WeatherStore {
            location: Some(loc()),
            cache: Some(cache(1000)),
            ..WeatherStore::default()
        };
        assert!(!snapshot_of(&store, 999).stale);
        assert!(snapshot_of(&store, 1000).stale);
        assert!(snapshot_of(&WeatherStore::default(), 1000).cache.is_none());
    }

    #[test]
    fn normalize_location_validates_and_trims() {
        let mut l = loc();
        l.name = "  上海  ".into();
        l.country = " 中国 ".into();
        let n = normalize_location(l).unwrap();
        assert_eq!(n.name, "上海");
        assert_eq!(n.country, "中国");

        assert!(normalize_location(WeatherLocation::default()).is_none());
        assert!(normalize_location(WeatherLocation {
            name: "x".into(),
            latitude: 100.0,
            longitude: 0.0,
            ..WeatherLocation::default()
        })
        .is_none());
        assert!(normalize_location(WeatherLocation {
            name: "x".into(),
            latitude: f64::NAN,
            longitude: 0.0,
            ..WeatherLocation::default()
        })
        .is_none());
    }

    const OPEN_METEO_SAMPLE: &str = r#"{
        "current": {
            "temperature_2m": 7.7,
            "relative_humidity_2m": 43,
            "weather_code": 0,
            "wind_speed_10m": 6.0,
            "is_day": 1
        },
        "daily": {
            "time": ["2026-12-08", "2026-12-09"],
            "weather_code": [0, 61],
            "temperature_2m_max": [9.1, 8.2],
            "temperature_2m_min": [2.3, 1.1],
            "precipitation_probability_max": [10, 80]
        }
    }"#;

    #[test]
    fn parse_open_meteo_response() {
        let c = parse_open_meteo(OPEN_METEO_SAMPLE, 5000).unwrap();
        assert_eq!(c.fetched_at, 5000);
        assert_eq!(c.expires_at, 5000 + CACHE_TTL_SECS);
        assert_eq!(c.source, "open-meteo");
        assert!((c.current.temp_c - 7.7).abs() < 1e-9);
        assert_eq!(c.current.code, 0);
        assert_eq!(c.current.humidity, 43);
        assert!(c.current.is_day);
        assert_eq!(c.current.high_c, 9.1);
        assert_eq!(c.current.low_c, 2.3);
        assert_eq!(c.daily.len(), 2);
        assert_eq!(c.daily[1].date, "2026-12-09");
        assert_eq!(c.daily[1].code, 61);
        assert_eq!(c.daily[1].precip_prob, 80);
    }

    #[test]
    fn parse_open_meteo_rejects_bad_payload() {
        assert!(parse_open_meteo("not json", 0).is_err());
        assert!(parse_open_meteo(r#"{"current":{}}"#, 0).is_err());
        assert!(
            parse_open_meteo(r#"{"current":{"temperature_2m":1},"daily":{"time":[]}}"#, 0).is_err()
        );
    }

    const WTTR_SAMPLE: &str = r#"{
        "current_condition": [{
            "temp_C": "7",
            "humidity": "43",
            "weatherCode": "113",
            "weatherDesc": [{"value": "Sunny"}],
            "windspeedKmph": "6"
        }],
        "weather": [
            {"date": "2026-12-08", "maxtempC": "9", "mintempC": "2",
             "hourly": [{"weatherCode": "113", "chanceofrain": "10"}]},
            {"date": "2026-12-09", "maxtempC": "8", "mintempC": "1",
             "hourly": [{"weatherCode": "296", "chanceofrain": "80"}]}
        ]
    }"#;

    #[test]
    fn parse_wttr_response() {
        let c = parse_wttr(WTTR_SAMPLE, 100).unwrap();
        assert_eq!(c.source, "wttr.in");
        assert_eq!(c.current.temp_c, 7.0);
        assert_eq!(c.current.code, 0);
        assert_eq!(c.current.description, "Sunny");
        assert_eq!(c.current.humidity, 43);
        assert_eq!(c.daily.len(), 2);
        assert_eq!(c.daily[1].code, 61); // WWO 296 → WMO 61
        assert_eq!(c.daily[1].precip_prob, 80);
        assert!(parse_wttr("{}", 0).is_err());
    }

    #[test]
    fn wwo_mapping_covers_common_weather() {
        assert_eq!(wwo_to_wmo(113), 0);
        assert_eq!(wwo_to_wmo(116), 2);
        assert_eq!(wwo_to_wmo(122), 3);
        assert_eq!(wwo_to_wmo(143), 45);
        assert_eq!(wwo_to_wmo(296), 61);
        assert_eq!(wwo_to_wmo(308), 65);
        assert_eq!(wwo_to_wmo(326), 71);
        assert_eq!(wwo_to_wmo(389), 95);
    }

    #[test]
    fn store_roundtrip_and_corrupt_fallback() {
        let dir = unique_dir("store");
        let p = dir.join("weather.json");
        let store = WeatherStore {
            location: Some(loc()),
            cache: Some(cache(2000)),
            failure_count: 2,
            last_attempt_at: 900,
            next_retry_at: 1200,
            ..WeatherStore::default()
        };
        save_store_at(&p, &store).unwrap();
        // 再写一次才会生成 .bak（原子写覆盖前备份）
        save_store_at(&p, &store).unwrap();
        assert_eq!(load_store_at(&p), store);

        // 主文件损坏 → 回退 .bak（上一次写入内容）
        fs::write(&p, b"{{{bad json").unwrap();
        let loaded = load_store_at(&p);
        assert_eq!(loaded.location, Some(loc()));

        // 主/备均缺失 → 默认值
        let empty = load_store_at(&dir.join("missing.json"));
        assert_eq!(empty, WeatherStore::default());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn legacy_store_without_new_fields_loads() {
        let raw = r#"{"location":{"name":"北京","latitude":39.9,"longitude":116.4}}"#;
        let s: WeatherStore = serde_json::from_str(raw).unwrap();
        assert_eq!(s.cache, None);
        assert_eq!(s.failure_count, 0);
        assert_eq!(s.next_retry_at, 0);
    }
}
