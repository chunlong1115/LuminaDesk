import { create } from "zustand";
import {
  EVENTS,
  onEvent,
  weatherGet,
  weatherRefresh,
  weatherSetLocation,
  type WeatherLocation,
  type WeatherSnapshot,
} from "../lib/ipc";

/** 自动刷新间隔（与 Rust CACHE_TTL_SECS 一致：30 分钟） */
const AUTO_REFRESH_MS = 30 * 60 * 1000;

interface WeatherState {
  snapshot: WeatherSnapshot | null;
  /** 首次快照是否已读取（区分「加载中」与「未设置城市」） */
  hydrated: boolean;
  /** 是否正在刷新（手动/自动共用） */
  loading: boolean;
  /** 最近一次失败原因（有缓存时仍展示旧数据） */
  error: string | null;
  /** 从 Rust 读取快照 + 订阅广播 + 启动 30 分钟自动刷新（幂等） */
  hydrate: () => void;
  /** force=true 为手动刷新，可绕过缓存与退避 */
  refresh: (force?: boolean) => Promise<void>;
  /** 保存城市并立即刷新一次 */
  setLocation: (location: WeatherLocation) => Promise<void>;
}

let hydrated = false;
let timer: number | null = null;
let visibilityBound = false;

/** 仅测试用：重置水合与定时器 */
export function _resetForTest(): void {
  hydrated = false;
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

export const useWeather = create<WeatherState>((set, get) => ({
  snapshot: null,
  hydrated: false,
  loading: false,
  error: null,

  hydrate: () => {
    if (hydrated) return;
    hydrated = true;
    void (async () => {
      try {
        const snapshot = await weatherGet();
        set({ snapshot, hydrated: true });
        await onEvent<WeatherSnapshot>(EVENTS.weatherChanged, (payload) => {
          set({ snapshot: payload });
        });
        if (timer === null) {
          timer = window.setInterval(() => {
            // 窗口隐藏时暂停刷新；恢复可见后由 visibilitychange 补一次
            if (document.hidden) return;
            void get().refresh(false);
          }, AUTO_REFRESH_MS);
        }
        if (!visibilityBound) {
          visibilityBound = true;
          document.addEventListener("visibilitychange", () => {
            if (!document.hidden) void get().refresh(false);
          });
        }
        // 首次读取后按缓存/退避策略尝试一次（命中缓存时零请求）
        void get().refresh(false);
      } catch (e) {
        console.error("weather hydrate failed", e);
        hydrated = false; // 允许重试
        set({ hydrated: true, error: "天气配置读取失败" });
      }
    })();
  },

  refresh: async (force = false) => {
    if (get().loading) return;
    set({ loading: true });
    try {
      const result = await weatherRefresh(force);
      set({ snapshot: result.snapshot, error: result.error, loading: false });
    } catch (e) {
      set({ error: String(e), loading: false });
    }
  },

  setLocation: async (location) => {
    const snapshot = await weatherSetLocation(location);
    set({ snapshot, error: null });
    await get().refresh(true);
  },
}));
