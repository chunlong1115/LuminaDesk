/**
 * 文件移动/重命名后同步路径列表（Dock 固定项等）。
 * - 精确等于旧路径 → 替换为新路径
 * - 位于被移动/重命名的文件夹内部 → 替换前缀
 * - Windows 路径大小写不敏感；替换后去重并保留首次出现位置
 */

function stripTrailingSep(p: string): string {
  return p.replace(/[\\/]+$/, "");
}

/** 无变化时返回原数组引用（便于调用方用引用比较判断是否需要写盘） */
export function remapPathList(items: string[], from: string, to: string): string[] {
  const src = stripTrailingSep(from);
  const dst = stripTrailingSep(to);
  if (!src || !dst || src.toLowerCase() === dst.toLowerCase()) return items;

  const srcKey = src.toLowerCase();
  let changed = false;
  const mapped = items.map((p) => {
    const key = p.toLowerCase();
    if (key === srcKey) {
      changed = true;
      return dst;
    }
    if (key.startsWith(`${srcKey}\\`) || key.startsWith(`${srcKey}/`)) {
      changed = true;
      return `${dst}${p.slice(src.length)}`;
    }
    return p;
  });
  if (!changed) return items;

  const seen = new Set<string>();
  return mapped.filter((p) => {
    const key = p.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 列表中是否已有该路径（Windows 大小写不敏感、忽略尾部分隔符） */
export function hasPath(items: string[], path: string): boolean {
  const key = stripTrailingSep(path).toLowerCase();
  if (!key) return false;
  return items.some((p) => stripTrailingSep(p).toLowerCase() === key);
}

/** 删除文件/文件夹后剔除失效项（含被删文件夹内部的子项）；无变化返回原引用 */
export function prunePathList(items: string[], removed: string): string[] {
  const key = stripTrailingSep(removed).toLowerCase();
  if (!key) return items;
  const out = items.filter((p) => {
    const k = p.toLowerCase();
    return k !== key && !k.startsWith(`${key}\\`) && !k.startsWith(`${key}/`);
  });
  return out.length === items.length ? items : out;
}

/**
 * 找出批量存在性校验后已失效的路径（Dock 幽灵项自愈）。
 * `exists` 与 `items` 按下标对应；缺失的回包按“存在”处理，
 * 避免后端返回长度不一致时误删用户固定项。
 * 无缺失时返回空数组。
 */
export function missingPaths(items: string[], exists: boolean[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const p = items[i];
    if (p !== undefined && exists[i] === false) out.push(p);
  }
  return out;
}

