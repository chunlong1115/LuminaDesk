/** 收纳箱名称校验纯函数 */

/** 名称最大长度（字符） */
export const GROUP_NAME_MAX = 24;

/**
 * 规范化用户输入的分组名：
 * 折叠连续空白、去首尾空白；空串回退 fallback；超长截断。
 */
export function sanitizeGroupName(
  raw: string,
  fallback: string,
  max = GROUP_NAME_MAX,
): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (!normalized) return fallback;
  if (normalized.length <= max) return normalized;
  return normalized.slice(0, max).trim() || fallback;
}
