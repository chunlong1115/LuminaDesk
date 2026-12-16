//! 事件常量（Rust 侧 emit，前端 listen；跨窗口状态一致性以 Rust 持久化为唯一数据源）
pub const LAYER_CHANGED: &str = "lumina://layer-changed";
pub const STATS_SAMPLE: &str = "lumina://stats-sample";
pub const FS_CHANGED: &str = "lumina://fs-changed";
pub const REATTACH_LIMIT: &str = "lumina://reattach-limit";
pub const DESKTOP_MENU_CLICK: &str = "lumina://desktop-menu-click";
/// 双击桌面空白处隐藏/显示全部桌面内容（Fences Quick-hide 思路）
pub const DESKTOP_QUICK_HIDE: &str = "lumina://desktop-quick-hide";
/// 全局媒体会话快照（SMTC：歌名/歌手/进度/播放状态；封面仅换曲时携带）
pub const MEDIA_CHANGED: &str = "lumina://media-changed";
/// 设置快照变更（Rust 单写者落盘后广播，各窗口以此收敛）
pub const SETTINGS_CHANGED: &str = "lumina://settings-changed";
/// 显示器拓扑变更（分辨率/缩放/排列/热插拔；payload 为 DisplaySnapshot）
pub const DISPLAY_CHANGED: &str = "lumina://display-changed";
/// 共享壁纸纹理变更（payload 为 glass::GlassTexture；前端按代次丢弃旧纹理）
pub const GLASS_CHANGED: &str = "lumina://glass-changed";
/// 音频频谱快照（WASAPI 环回；仅能量电平，约 20Hz）
pub const SPECTRUM_CHANGED: &str = "lumina://spectrum-changed";
