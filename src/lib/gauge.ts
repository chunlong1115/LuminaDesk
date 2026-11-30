/**
 * 圆环仪表进度弧长（纯函数，便于单测）。
 * pct 钳位 0..100，NaN/Infinity 归零；弧长按周长 2πr 折算。
 */
export function gaugeDash(pct: number, radius: number): { dash: number; rest: number } {
  const p = Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0;
  const c = 2 * Math.PI * radius;
  const dash = (p / 100) * c;
  return { dash, rest: c - dash };
}
