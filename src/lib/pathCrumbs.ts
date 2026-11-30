/** 面包屑层级项：path 用于跳转，label 用于展示 */
export interface PathCrumb {
  path: string;
  label: string;
}

const UNC_RE = /^[\\/]{2}[^\\/]/;
const DRIVE_ROOT_RE = /^[A-Za-z]:\\$/;

/**
 * 把 Windows 路径切成面包屑层级（最后一项为当前目录）。
 * - `C:\Users\me` → `C:\` › `Users` › `me`
 * - UNC `\\server\share\dir` → `\\server` › `share` › `dir`
 * - 正反斜杠混用、尾部分隔符均可处理
 */
export function buildCrumbs(path: string): PathCrumb[] {
  const isUnc = UNC_RE.test(path);
  const parts = path.split(/[/\\]+/).filter((s) => s.length > 0);
  if (parts.length === 0) return [{ path, label: path }];

  const result: PathCrumb[] = [];
  let acc = isUnc ? "\\\\" : "";
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i]!; // 已过滤空串，必有值
    if (i === 0 && !isUnc && seg.endsWith(":")) {
      // 盘符补齐根分隔符：C: → C:\
      acc = `${seg}\\`;
    } else if (acc.length === 0) {
      acc = seg;
    } else {
      // 上一级可能没有尾分隔符（相对路径），补齐后再拼接
      acc = acc.endsWith("\\") ? `${acc}${seg}\\` : `${acc}\\${seg}\\`;
    }
    // 盘符根保留末尾反斜杠（C:\ 是根目录，C: 是盘符相对路径）
    const clean = DRIVE_ROOT_RE.test(acc) ? acc : acc.replace(/[\\/]+$/, "");
    result.push({ path: clean, label: seg });
  }
  return result;
}
