import { create } from "zustand";

interface DesktopHiddenState {
  /** 是否临时隐藏全部桌面内容（图标/收纳箱/小组件；Dock 保留） */
  hidden: boolean;
  setHidden: (hidden: boolean) => void;
  toggle: () => void;
}

/**
 * 桌面快速隐藏（Fences Quick-hide 思路）：
 * 仅会话内状态，重启后恢复显示，避免用户忘记恢复后找不到内容。
 */
export const useDesktopHidden = create<DesktopHiddenState>((set) => ({
  hidden: false,
  setHidden: (hidden) => set({ hidden }),
  toggle: () => set((s) => ({ hidden: !s.hidden })),
}));
