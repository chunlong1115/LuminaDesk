//! 持久化模型（v2；字段变更必须走 `migration` 并保留旧字段默认值）
use serde::{Deserialize, Serialize};

use super::{default_schema_version, CURRENT_SCHEMA_VERSION};

pub const DEFAULT_ACCENT: &str = "#4cc2ff";
pub const DEFAULT_GLASS_TIER: &str = "auto";
pub const DEFAULT_PREFERRED_DISPLAY: &str = "primary";

/// 应用设置（settings.json v2）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Settings {
    /// 配置版本；旧文件缺省按 1 处理
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    /// 桌面层开关（false = 贴底普通窗口降级）
    #[serde(default = "default_true")]
    pub desktop_layer_enabled: bool,
    /// 容器不透明度 0.3-1.0
    #[serde(default = "default_one")]
    pub container_opacity: f64,
    /// 主题模式：light / dark / system
    #[serde(default = "default_theme_mode")]
    pub theme_mode: String,
    /// 强调色（#RRGGBB）
    #[serde(default = "default_accent")]
    pub accent_color: String,
    /// 选中图标背景：light / dark
    #[serde(default = "default_selected_background")]
    pub selected_icon_background: String,
    /// 桌面图标不透明度 0-1
    #[serde(default = "default_one")]
    pub icon_opacity: f64,
    /// 图标文字不透明度 0-1
    #[serde(default = "default_one")]
    pub label_opacity: f64,
    /// 图标发光
    #[serde(default)]
    pub icon_glow: bool,
    /// 隐藏非快捷方式文件扩展名
    #[serde(default)]
    pub hide_extension: bool,
    /// 全局字体族；空串表示系统默认
    #[serde(default)]
    pub font_family: String,
    /// 图标文字字号（逻辑像素）
    #[serde(default = "default_font_size")]
    pub font_size: u32,
    /// 桌面网格宽度（逻辑像素）
    #[serde(default = "default_grid_width")]
    pub grid_width: i32,
    /// 桌面网格高度（逻辑像素）
    #[serde(default = "default_grid_height")]
    pub grid_height: i32,
    /// 玻璃效果总开关
    #[serde(default)]
    pub glass_enabled: bool,
    /// 画质档位：auto / high / balanced / performance
    #[serde(default = "default_glass_tier")]
    pub glass_tier: String,
    /// 选中图标是否使用玻璃背景
    #[serde(default)]
    pub selected_glass: bool,
    /// 自动备份开关
    #[serde(default = "default_true")]
    pub backup_enabled: bool,
    /// 自动备份保留数量
    #[serde(default = "default_backup_retention")]
    pub backup_retention: u32,
    /// 控制台/弹窗首选屏幕：primary / cursor
    #[serde(default = "default_preferred_display")]
    pub preferred_display: String,
    /// 副屏接管（默认关闭；双屏验证后再引导开启）
    #[serde(default)]
    pub secondary_display_enabled: bool,
    /// 桌面右键替换（WH_MOUSE_LL 钩子，默认关闭）
    #[serde(default)]
    pub desktop_menu_enabled: bool,
    /// 双击桌面空白处隐藏/显示全部桌面内容（复用鼠标钩子）
    #[serde(default)]
    pub quick_hide_enabled: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            desktop_layer_enabled: true,
            container_opacity: 1.0,
            theme_mode: default_theme_mode(),
            accent_color: default_accent(),
            selected_icon_background: default_selected_background(),
            icon_opacity: 1.0,
            label_opacity: 1.0,
            icon_glow: false,
            hide_extension: false,
            font_family: String::new(),
            font_size: default_font_size(),
            grid_width: default_grid_width(),
            grid_height: default_grid_height(),
            glass_enabled: false,
            glass_tier: default_glass_tier(),
            selected_glass: false,
            backup_enabled: true,
            backup_retention: default_backup_retention(),
            preferred_display: default_preferred_display(),
            secondary_display_enabled: false,
            desktop_menu_enabled: false,
            quick_hide_enabled: false,
        }
    }
}

impl Settings {
    /// 字段校验与钳位；不修改 schema_version（版本由迁移负责）
    pub fn normalized(mut self) -> Self {
        if !self.container_opacity.is_finite() {
            self.container_opacity = 1.0;
        }
        self.container_opacity = self.container_opacity.clamp(0.3, 1.0);
        self.icon_opacity = finite_clamp(self.icon_opacity, 1.0, 0.0, 1.0);
        self.label_opacity = finite_clamp(self.label_opacity, 1.0, 0.0, 1.0);
        self.theme_mode = normalize_theme(&self.theme_mode);
        self.accent_color = normalize_accent(&self.accent_color);
        self.selected_icon_background = match self.selected_icon_background.as_str() {
            "light" | "dark" => self.selected_icon_background,
            _ => default_selected_background(),
        };
        self.glass_tier = match self.glass_tier.as_str() {
            "auto" | "high" | "balanced" | "performance" => self.glass_tier,
            _ => default_glass_tier(),
        };
        self.preferred_display = match self.preferred_display.as_str() {
            "primary" | "cursor" => self.preferred_display,
            _ => default_preferred_display(),
        };
        self.font_size = self.font_size.clamp(10, 32);
        self.grid_width = self.grid_width.clamp(40, 160);
        self.grid_height = self.grid_height.clamp(40, 160);
        self.backup_retention = self.backup_retention.clamp(1, 50);
        self.font_family = self.font_family.trim().chars().take(128).collect();
        self
    }
}

fn finite_clamp(v: f64, fallback: f64, min: f64, max: f64) -> f64 {
    if v.is_finite() {
        v.clamp(min, max)
    } else {
        fallback
    }
}

fn normalize_theme(v: &str) -> String {
    match v {
        "light" => "light".into(),
        "dark" => "dark".into(),
        "system" | "auto" => "system".into(),
        _ => default_theme_mode(),
    }
}

fn normalize_accent(v: &str) -> String {
    let s = v.trim();
    let bytes = s.as_bytes();
    if bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit()) {
        s.to_string()
    } else {
        default_accent()
    }
}

fn default_true() -> bool {
    true
}

fn default_one() -> f64 {
    1.0
}

fn default_theme_mode() -> String {
    "dark".into()
}

fn default_accent() -> String {
    DEFAULT_ACCENT.into()
}

fn default_selected_background() -> String {
    "dark".into()
}

fn default_font_size() -> u32 {
    12
}

fn default_grid_width() -> i32 {
    104
}

fn default_grid_height() -> i32 {
    96
}

fn default_glass_tier() -> String {
    DEFAULT_GLASS_TIER.into()
}

fn default_preferred_display() -> String {
    DEFAULT_PREFERRED_DISPLAY.into()
}

fn default_backup_retention() -> u32 {
    10
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_settings_without_quick_hide_defaults_false() {
        let json = r#"{
            "desktop_layer_enabled": true,
            "container_opacity": 0.8,
            "theme": "dark",
            "desktop_menu_enabled": true
        }"#;
        let s: Settings = serde_json::from_str(json).expect("旧配置应可反序列化");
        assert_eq!(s.schema_version, 1);
        assert!(s.desktop_menu_enabled);
        assert!(!s.quick_hide_enabled);
        assert_eq!(s.theme_mode, "dark");
    }

    #[test]
    fn normalize_clamps_invalid_values() {
        let s = Settings {
            container_opacity: 0.0,
            icon_opacity: f64::NAN,
            label_opacity: 5.0,
            theme_mode: "neon".into(),
            accent_color: "red".into(),
            font_size: 999,
            grid_width: 1,
            grid_height: 9999,
            backup_retention: 0,
            ..Default::default()
        };
        let n = s.normalized();
        assert_eq!(n.container_opacity, 0.3);
        assert_eq!(n.icon_opacity, 1.0);
        assert_eq!(n.label_opacity, 1.0);
        assert_eq!(n.theme_mode, "dark");
        assert_eq!(n.accent_color, DEFAULT_ACCENT);
        assert_eq!(n.font_size, 32);
        assert_eq!(n.grid_width, 40);
        assert_eq!(n.grid_height, 160);
        assert_eq!(n.backup_retention, 1);
    }

    #[test]
    fn normalize_keeps_valid_custom_values() {
        let s = Settings {
            theme_mode: "system".into(),
            accent_color: "#12AbEf".into(),
            glass_tier: "performance".into(),
            preferred_display: "cursor".into(),
            font_family: "  Noto Sans SC  ".into(),
            ..Default::default()
        };
        let n = s.normalized();
        assert_eq!(n.theme_mode, "system");
        assert_eq!(n.accent_color, "#12AbEf");
        assert_eq!(n.glass_tier, "performance");
        assert_eq!(n.preferred_display, "cursor");
        assert_eq!(n.font_family, "Noto Sans SC");
    }

    #[test]
    fn default_settings_are_current_version_and_sane() {
        let s = Settings::default();
        assert_eq!(s.schema_version, CURRENT_SCHEMA_VERSION);
        assert!(s.desktop_layer_enabled);
        assert_eq!(s.container_opacity, 1.0);
        assert_eq!(s.grid_width, 104);
        assert_eq!(s.grid_height, 96);
    }
}
