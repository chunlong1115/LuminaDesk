import { create } from "zustand";

interface RenameGroupState {
  /** 正在重命名的分组 id；null = 无 */
  target: string | null;
  request: (id: string) => void;
  clear: () => void;
}

/**
 * 收纳箱重命名请求：菜单/新建流程跨组件发起，
 * IconBox 渲染的内联输入框消费并在结束（提交/取消）时 clear。
 */
export const useGroupRename = create<RenameGroupState>((set) => ({
  target: null,
  request: (id) => set({ target: id }),
  clear: () => set({ target: null }),
}));
