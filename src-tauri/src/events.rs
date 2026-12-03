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
