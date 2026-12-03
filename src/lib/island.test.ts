import { describe, expect, it } from "vitest";
import { islandSubtitle, islandTitle, islandVisible } from "./island";

describe("islandVisible", () => {
  it("仅有媒体会话时可见", () => {
    expect(islandVisible({ has_session: true })).toBe(true);
    expect(islandVisible({ has_session: false })).toBe(false);
  });
});

describe("islandTitle / islandSubtitle", () => {
  it("空字段回退", () => {
    expect(islandTitle({ title: "晴天" })).toBe("晴天");
    expect(islandTitle({ title: "" })).toBe("未知曲目");
    expect(islandSubtitle({ artist: "周杰伦", album: "叶惠美" })).toBe("周杰伦");
    expect(islandSubtitle({ artist: "", album: "叶惠美" })).toBe("叶惠美");
    expect(islandSubtitle({ artist: "", album: "" })).toBe("未知歌手");
  });
});
