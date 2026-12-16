import { create } from "zustand";
import {
  EVENTS,
  onEvent,
  spectrumGet,
  spectrumSubscribe,
  type SpectrumSnapshot,
} from "../lib/ipc";

/** 空频谱快照（无输出端点；32 段全零） */
export const EMPTY_SPECTRUM: SpectrumSnapshot = {
  has_source: false,
  silent: true,
  bands: 32,
  levels: new Array(32).fill(0),
};

interface SpectrumState {
  snapshot: SpectrumSnapshot;
  apply: (payload: SpectrumSnapshot) => void;
  /** 订阅：计数 0→1 时启动 Rust 采集线程并监听事件（按需采集） */
  subscribe: () => void;
  /** 退订：计数归零时停止采集并摘除监听（幂等） */
  unsubscribe: () => void;
}

/** 订阅引用计数与事件监听句柄（模块级；跨组件共享同一采集线程） */
let refCount = 0;
let unlisten: (() => void) | null = null;

/** 读取当前引用计数（函数边界阻断 TS 流收窄：异步闭包内回读需真实值） */
function refCountNow(): number {
  return refCount;
}

/** 仅测试用：重置订阅状态 */
export function _resetForTest(): void {
  refCount = 0;
  unlisten = null;
}

/** 音频频谱状态（Rust 约 20Hz 推送；前端零轮询） */
export const useSpectrum = create<SpectrumState>((set, get) => ({
  snapshot: EMPTY_SPECTRUM,
  apply: (payload) => set({ snapshot: payload }),
  subscribe: () => {
    refCount += 1;
    if (refCount !== 1) return;
    void (async () => {
      try {
        await spectrumSubscribe(true);
        if (refCountNow() === 0) {
          // 订阅在途时已全部退订（StrictMode 双挂载等）→ 立即补退订
          void spectrumSubscribe(false).catch(() => {});
          return;
        }
        const off = await onEvent<SpectrumSnapshot>(EVENTS.spectrumChanged, (p) => {
          get().apply(p);
        });
        if (refCountNow() === 0) {
          off();
          void spectrumSubscribe(false).catch(() => {});
          return;
        }
        unlisten = off;
        // 首帧补水：覆盖订阅前已有线程产出的快照
        get().apply(await spectrumGet());
      } catch (e) {
        console.error("spectrum subscribe failed", e);
        if (refCountNow() > 0) refCount -= 1;
      }
    })();
  },
  unsubscribe: () => {
    if (refCount === 0) return;
    refCount -= 1;
    if (refCount !== 0) return;
    unlisten?.();
    unlisten = null;
    void spectrumSubscribe(false).catch(() => {});
  },
}));
