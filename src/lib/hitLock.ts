import {
  CHROME_WINDOW_LABEL,
  WIDGETS_WINDOW_LABEL,
  widgetsHitLock,
} from "./ipc";

/** 当前浮层窗口 label：chrome-0 内的 Dock 拖动锁必须落在 chrome 窗口，否则穿透会打断拖动 */
const WINDOW_LABEL =
  new URLSearchParams(window.location.search).get("role") === "chrome"
    ? CHROME_WINDOW_LABEL
    : WIDGETS_WINDOW_LABEL;

/**
 * 命中锁（拖拽/缩放期间让整窗接收鼠标）：
 * 全局单一状态，拖拽时暂停命中区上报，结束后补报一次，
 * 避免每帧 DOM 变化触发 getBoundingClientRect + IPC。
 * 锁按窗口 label 隔离（widgets-0 / chrome-0）。
 */
let locked = false;
const listeners = new Set<(locked: boolean) => void>();

export function setHitLock(value: boolean): void {
  if (locked === value) return;
  locked = value;
  void widgetsHitLock(WINDOW_LABEL, value);
  for (const cb of listeners) cb(value);
}

export function isHitLocked(): boolean {
  return locked;
}

export function onHitLockChange(cb: (locked: boolean) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
