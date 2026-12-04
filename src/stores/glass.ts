import { create } from "zustand";
import { isFrameBudgetExceeded, type GlassTexture } from "../lib/glass";
import {
  EVENTS,
  glassGet,
  glassRefresh,
  onEvent,
  settingsGet,
  type AppSettings,
} from "../lib/ipc";
import { onHitLockChange } from "../lib/hitLock";

interface GlassState {
  /** 当前共享壁纸纹理（Rust 采样；代次单调递增） */
  texture: GlassTexture | null;
  /** 玻璃效果总开关（设置镜像） */
  enabled: boolean;
  /** 画质档位设置（auto/high/balanced/performance） */
  tier: string;
  /** 拖动/缩放中：临时关闭模糊，使用半透明纯色 */
  dragging: boolean;
  /** 启动帧时间超预算后的会话内降档（只降不升） */
  degraded: boolean;
  hydrate: () => void;
  refresh: () => Promise<void>;
}

let hydrated = false;

/**
 * 启动 3 秒帧时间采样（规范 2.3）：平均帧时间 > 20ms 或掉帧率 > 10%
 * 时自动降档（关闭模糊，保留纹理）。单向降档，避免反复抖动。
 */
function monitorFrames(): void {
  if (typeof requestAnimationFrame !== "function") return;
  const samples: number[] = [];
  let dropped = 0;
  let last = performance.now();
  const start = last;

  const tick = (now: number) => {
    const dt = now - last;
    last = now;
    // 过长的停顿（窗口被遮挡/断点）不计入平均值，只记为掉帧
    if (dt > 0 && dt <= 100) samples.push(dt);
    else if (dt > 100) dropped += 1;

    if (now - start < 3000) {
      requestAnimationFrame(tick);
      return;
    }
    const avg = samples.length > 0 ? samples.reduce((a, b) => a + b, 0) / samples.length : 0;
    const total = samples.length + dropped;
    const ratio = total > 0 ? dropped / total : 0;
    if (isFrameBudgetExceeded(avg, ratio)) {
      useGlass.setState({ degraded: true });
      console.info(
        `[lumina] glass auto-degraded: avg=${avg.toFixed(1)}ms dropped=${(ratio * 100).toFixed(0)}%`,
      );
    }
  };

  requestAnimationFrame((t) => {
    last = t;
    requestAnimationFrame(tick);
  });
}

/** 毛玻璃共享纹理状态：Rust 为唯一采样方，事件按代次收敛。 */
export const useGlass = create<GlassState>((set, get) => ({
  texture: null,
  enabled: false,
  tier: "auto",
  dragging: false,
  degraded: false,

  hydrate: () => {
    if (hydrated) return;
    hydrated = true;
    // 拖动/缩放期间命中锁置位 → 临时纯色，结束后 1 帧内恢复
    onHitLockChange((locked) => set({ dragging: locked }));

    void (async () => {
      try {
        const s = await settingsGet();
        set({ enabled: s.glass_enabled, tier: s.glass_tier });
        set({ texture: await glassGet() });
        if (s.glass_enabled) monitorFrames();

        await onEvent<GlassTexture>(EVENTS.glassChanged, (t) => {
          const cur = get().texture;
          // 代次丢弃：旧纹理不得覆盖新纹理
          if (cur && t.generation < cur.generation) return;
          set({ texture: t });
        });

        await onEvent<AppSettings>(EVENTS.settingsChanged, (next) => {
          const prev = get();
          set({ enabled: next.glass_enabled, tier: next.glass_tier });
          if (prev.enabled !== next.glass_enabled || prev.tier !== next.glass_tier) {
            void get().refresh();
          }
        });
      } catch (e) {
        console.error("glass hydrate failed", e);
        hydrated = false; // 允许重试
      }
    })();
  },

  refresh: async () => {
    try {
      set({ texture: await glassRefresh() });
    } catch (e) {
      console.error("glass refresh failed", e);
    }
  },
}));
