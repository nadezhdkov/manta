import type { QuotaRow } from "../api/types.ts";

export type QuotaWindow = { window: string; percent: number | null; reset: string | null; exhausted: boolean; stale: boolean };
export type QuotaAgent = { adapter: string; name: string; windows: QuotaWindow[] };

const NAMES: Record<string, string> = { "claude-code": "Claude", codex: "Codex" };

/** "1h 1m", "5d 9h", "12m": the time left until a reset, or null when there is none or it has passed. */
export function untilReset(iso: string | null, now = Date.now()): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso) - now;
  if (Number.isNaN(ms) || ms <= 0) return null;
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${Math.max(m, 1)}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/**
 * What agents last reported about their plan limits, grouped by agent. A reading is only as fresh as the last run that
 * reported it, so one whose reset time has passed is marked `stale`: its window has probably started over.
 */
export function groupQuota(rows: readonly QuotaRow[], now = Date.now()): QuotaAgent[] {
  const byAgent = new Map<string, QuotaAgent>();
  for (const r of rows) {
    const agent = byAgent.get(r.adapter) ?? { adapter: r.adapter, name: NAMES[r.adapter] ?? r.adapter, windows: [] };
    const reset = untilReset(r.resets_at, now);
    agent.windows.push({
      window: r.window,
      percent: r.utilization === null ? null : Math.round(r.utilization),
      reset,
      exhausted: r.exhausted && reset !== null,
      stale: r.resets_at !== null && reset === null,
    });
    byAgent.set(r.adapter, agent);
  }
  return [...byAgent.values()];
}
