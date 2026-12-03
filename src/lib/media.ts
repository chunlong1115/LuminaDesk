import type { MediaSnapshot } from "./ipc";

/**
 * 音乐组件纯逻辑：时间格式化、进度外推、封面合并。
 * Rust 侧约 1Hz 推送快照，播放中前端用「快照时间点 + 经过时间」平滑进度。
 */

/** 毫秒 → m:ss（非法/负值 → 0:00） */
export function formatTrackTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

type ProgressSource = Pick<
  MediaSnapshot,
  "has_session" | "playing" | "position_ms" | "duration_ms"
>;

/**
 * 当前播放位置：播放中按快照后的经过时间外推，暂停时保持快照值；
 * 无会话/时长为 0 返回 0，结果钳位到 duration。
 */
export function progressAt(snapshot: ProgressSource, elapsedMs: number): number {
  if (!snapshot.has_session) return 0;
  const base = Number.isFinite(snapshot.position_ms)
    ? Math.max(0, snapshot.position_ms)
    : 0;
  const duration = Number.isFinite(snapshot.duration_ms)
    ? Math.max(0, snapshot.duration_ms)
    : 0;
  if (duration === 0) return 0;
  const delta =
    snapshot.playing && Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  return Math.min(duration, base + delta);
}

/** 进度比例 0..1（时长为 0 时 0） */
export function progressRatio(positionMs: number, durationMs: number): number {
  if (!Number.isFinite(positionMs) || !Number.isFinite(durationMs) || durationMs <= 0) {
    return 0;
  }
  return Math.min(1, Math.max(0, positionMs / durationMs));
}

/** 封面合并：undefined = 沿用上次；null = 清空；字符串 = 替换 */
export function mergeArtwork(
  previous: string | null,
  next: string | null | undefined,
): string | null {
  return next === undefined ? previous : next;
}
