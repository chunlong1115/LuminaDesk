//! 持久化模型（阶段 2-4 逐步填充；字段变更注意 serde 默认值兼容）
use serde::{Deserialize, Serialize};

/// 应用设置
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Settings {
    /// 桌面层开关（false = 贴底普通窗口降级）
    pub desktop_layer_enabled: bool,
    // 说明：widgets_in_container（组件合并进容器）已移除——容器位于图标层之下
    // 无法接收点击；旧 settings.json 中的该字段由 serde 忽略
    /// 容器不透明度 0.0-1.0
    pub container_opacity: f64,
    /// 主题（v1 仅 dark）
    pub theme: String,
    /// 桌面右键替换（WH_MOUSE_LL 钩子，默认关闭）
    pub desktop_menu_enabled: bool,
    /// 双击桌面空白处隐藏/显示全部桌面内容（复用鼠标钩子，默认关闭）
    /// 旧版 settings.json 无此字段，serde(default) 保证向后兼容
    #[serde(default)]
    pub quick_hide_enabled: bool,
}

#[cfg(test)]
mod tests {
    use super::Settings;

    /// 旧版 settings.json 没有 quick_hide_enabled，读取时必须回退为默认 false
    #[test]
    fn legacy_settings_without_quick_hide_defaults_false() {
        let json = r#"{
            "desktop_layer_enabled": true,
            "container_opacity": 0.8,
            "theme": "dark",
            "desktop_menu_enabled": true
        }"#;
        let s: Settings = serde_json::from_str(json).expect("旧配置应可反序列化");
        assert!(s.desktop_menu_enabled);
        assert!(!s.quick_hide_enabled);
    }
}
