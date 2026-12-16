import { useEffect, type ComponentType } from "react";
import { useWidgets, type WidgetKind } from "../../stores/widgets";
import { Clock } from "./Clock";
import { CpuMem } from "./CpuMem";
import { DateWidget } from "./Date";
import { Music } from "./Music";
import { Notes } from "./Notes";
import { Todo } from "./Todo";
import { Weather } from "./Weather";
import { WidgetBox } from "./WidgetBox";
import styles from "./WidgetsLayer.module.css";

/** 组件 → 渲染器映射（便签坐标独立于卡片位，特殊处理） */
const RENDERERS: Record<WidgetKind, ComponentType> = {
  clock: Clock,
  date: DateWidget,
  cpuMem: CpuMem,
  notes: Notes,
  todo: Todo,
  music: Music,
  weather: Weather,
};

/**
 * 小组件层：仅在 widgets-0 浮层窗口渲染（容器位于图标层之下，无法接收点击）。
 * 每个组件以 DeskBox 风格格子（WidgetBox）承载：标题栏拖动、右下角缩放、折叠胶囊。
 * 层本身不拦截鼠标（pointer-events:none），格子各自接收事件，
 * 空白区点击经 WM_NCHITTEST 透传给桌面图标层。
 */
export function WidgetsLayer() {
  const widgets = useWidgets((s) => s.widgets);

  // 水合：从 Rust 加载配置 + 订阅 widgets-changed 广播（幂等，StrictMode 双挂载安全）
  useEffect(() => {
    useWidgets.getState().hydrate();
  }, []);
  return (
    <div className={styles.layer}>
      {widgets.map((w) => {
        const Cmp = RENDERERS[w.kind];
        if (w.kind === "notes") {
          // 便签为独立浮卡（各自坐标/尺寸），不套格子
          return <Cmp key={w.id} />;
        }
        return (
          <WidgetBox
            key={w.id}
            config={w}
            center={w.kind === "clock" || w.kind === "date"}
          >
            <Cmp />
          </WidgetBox>
        );
      })}
    </div>
  );
}
