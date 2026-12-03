import type { MediaSnapshot } from "./ipc";

/**
 * 灵动岛纯逻辑：可见性与文案回退。
 * 无媒体会话时隐藏，避免顶部常驻命中区遮挡桌面。
 */

export function islandVisible(
  snapshot: Pick<MediaSnapshot, "has_session">,
): boolean {
  return snapshot.has_session;
}

/** 标题：空标题回退 */
export function islandTitle(snapshot: Pick<MediaSnapshot, "title">): string {
  return snapshot.title || "未知曲目";
}

/** 副标题：歌手优先，其次专辑 */
export function islandSubtitle(
  snapshot: Pick<MediaSnapshot, "artist" | "album">,
): string {
  return snapshot.artist || snapshot.album || "未知歌手";
}
