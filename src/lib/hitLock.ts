import { widgetsHitLock } from "./ipc";

/**
 * 命中锁（拖拽/缩放期间让整窗接收鼠标）：
 * 全局单一状态，拖拽时暂停命中区上报，结束后补报一次，
 * 避免每帧 DOM 变化触发 getBoundingClientRect + IPC。
 */
let locked = false;
const listeners = new Set<(locked: boolean) => void>();

export function setHitLock(value: boolean): void {
  if (locked === value) return;
  locked = value;
  void widgetsHitLock(value);
  for (const cb of listeners) cb(value);
}

export function isHitLocked(): boolean {
  return locked;
}

export function onHitLockChange(cb: (locked: boolean) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
