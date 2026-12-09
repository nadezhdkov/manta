import type { UsageDay } from "../api/types.ts";

/** 1234 → "1.2k", 4_800_000 → "4.8M": the size of a token count, for a card. */
export function compact(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)}M`;
}

/** 0 for no activity, then 1-4 by how close the day is to the busiest one. */
export function heatLevel(value: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (value <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((value / max) * 4))) as 1 | 2 | 3 | 4;
}

export type HeatCell = { day: string; level: 0 | 1 | 2 | 3 | 4; calls: number } | null;

/** The days as a grid that fills down a week (Monday first) then across: leading blanks line the first day up with its weekday. */
export function heatCells(daily: readonly UsageDay[]): HeatCell[] {
  if (!daily.length) return [];
  const max = Math.max(...daily.map((d) => d.calls));
  const first = (new Date(`${daily[0]!.day}T00:00:00Z`).getUTCDay() + 6) % 7;
  return [...Array.from({ length: first }, () => null), ...daily.map((d) => ({ day: d.day, level: heatLevel(d.calls, max), calls: d.calls }))];
}

export type Bar = { x: number; y: number; w: number; h: number; day: string; value: number };

/** Bars for a chart `width` x `height` wide: one per day, tallest = full height, a 1px stub for a non-zero day so it can be seen. */
export function bars(values: readonly { day: string; value: number }[], width: number, height: number): Bar[] {
  if (!values.length) return [];
  const max = Math.max(...values.map((v) => v.value), 0);
  const slot = width / values.length;
  const w = Math.max(1, slot * 0.7);
  return values.map((v, i) => {
    const h = v.value <= 0 || max <= 0 ? 0 : Math.max(1, (v.value / max) * height);
    return { x: i * slot + (slot - w) / 2, y: height - h, w, h, day: v.day, value: v.value };
  });
}
