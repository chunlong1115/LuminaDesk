import { create } from "zustand";
import {
  EVENTS,
  mediaGet,
  mediaSubscribe,
  onEvent,
  type MediaSnapshot,
} from "../lib/ipc";
import { mergeArtwork } from "../lib/media";

/** 空媒体快照（无会话） */
export const EMPTY_MEDIA: MediaSnapshot = {
  has_session: false,
  track_id: "",
  title: "",
  artist: "",
  album: "",
  playing: false,
  position_ms: 0,
  duration_ms: 0,
};

interface MediaState {
  snapshot: MediaSnapshot;
  /** 当前曲目封面（data URL；null = 无封面） */
  artwork: string | null;
  /** 快照到达时间（progressAt 外推起点） */
  receivedAt: number;
  apply: (payload: MediaSnapshot) => void;
  /** 订阅：计数 0→1 时启动 Rust 媒体线程并监听事件 */
  subscribe: () => void;
  /** 退订：计数归零时停摆媒体线程并摘除监听（幂等） */
  unsubscribe: () => void;
}

/** 订阅引用计数与事件监听句柄（模块级；跨组件共享同一 Rust 工作线程） */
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

/** 全局媒体会话状态（Rust 1Hz 推送；前端零轮询） */
export const useMedia = create<MediaState>((set, get) => ({
  snapshot: EMPTY_MEDIA,
  artwork: null,
  receivedAt: 0,
  apply: (payload) =>
    set((s) => ({
      snapshot: payload,
      // 事件不带 artwork 字段时沿用上次封面（见 Rust MediaSnapshot.artwork 语义）
      artwork: mergeArtwork(s.artwork, payload.artwork),
      receivedAt: Date.now(),
    })),
  subscribe: () => {
    refCount += 1;
    if (refCount !== 1) return;
    void (async () => {
      try {
        await mediaSubscribe(true);
        if (refCountNow() === 0) {
          // 订阅在途时已全部退订（StrictMode 双挂载等）→ 立即补退订
          void mediaSubscribe(false).catch(() => {});
          return;
        }
        const off = await onEvent<MediaSnapshot>(EVENTS.mediaChanged, (p) => {
          get().apply(p);
        });
        if (refCountNow() === 0) {
          off();
          void mediaSubscribe(false).catch(() => {});
          return;
        }
        unlisten = off;
        // 首帧补水（含封面缓存）：覆盖订阅前已存在的会话
        get().apply(await mediaGet());
      } catch (e) {
        console.error("media subscribe failed", e);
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
    void mediaSubscribe(false).catch(() => {});
  },
}));
