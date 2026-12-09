// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UsageDay, UsageOverview } from "../src/api/types.ts";

const Api = vi.hoisted(() => ({ usage: vi.fn(), runs: vi.fn() }));
vi.mock("../src/api/client.ts", async (original) => ({ ...(await original<typeof import("../src/api/client.ts")>()), Api }));

import { bars, compact, heatCells, heatLevel } from "../src/lib/overview.ts";
import OverviewView from "../src/views/OverviewView.vue";

const day = (d: string, calls: number, over: Partial<UsageDay> = {}): UsageDay => ({ day: d, calls, tokens_in: calls * 100, tokens_out: calls * 50, cached_tokens: 0, billed: calls * 0.1, plan: 0, ...over });

describe("overview helpers", () => {
  it("shortens counts", () => {
    expect([compact(0), compact(950), compact(1234), compact(48_000), compact(1_250_000), compact(48_000_000)]).toEqual(["0", "950", "1.2k", "48k", "1.3M", "48M"]);
  });
  it("levels a day against the busiest: 0 only for none, otherwise 1 to 4", () => {
    expect([heatLevel(0, 10), heatLevel(1, 10), heatLevel(5, 10), heatLevel(10, 10), heatLevel(3, 0)]).toEqual([0, 1, 2, 4, 0]);
  });
  it("lines the first day up with its weekday (Monday first)", () => {
    const cells = heatCells([day("2026-12-09", 2), day("2026-12-10", 4)]); // a Wednesday
    expect(cells.slice(0, 2)).toEqual([null, null]);
    expect(cells[2]).toMatchObject({ day: "2026-12-09", level: 2 });
    expect(cells[3]).toMatchObject({ level: 4 });
  });
  it("draws the tallest bar full height and a stub for a small non-zero day, nothing for zero", () => {
    const b = bars([{ day: "a", value: 0 }, { day: "b", value: 1 }, { day: "c", value: 1000 }], 300, 100);
    expect(b.map((x) => x.h)).toEqual([0, 1, 100]);
    expect(b[2]!.y).toBe(0);
  });
});

describe("OverviewView", () => {
  beforeEach(() => vi.resetAllMocks());
  const usage = (daily: UsageDay[]): UsageOverview => ({ days: daily.length, daily, models: [{ model: "big", calls: 3, tokens: 450, billed: 0.3, plan: 0 }], totals: { calls: 3, tokens_in: 300, tokens_out: 150, cached_tokens: 0, billed: 0.3, plan: 0 } });

  it("shows usage, cost, runs, activity and the model list from the data", async () => {
    Api.usage.mockResolvedValue(usage([day("2026-12-08", 1), day("2026-12-09", 2)]));
    Api.runs.mockResolvedValue([{ id: "r1", status: "done" }, { id: "r2", status: "executing" }, { id: "r3", status: "failed" }]);
    const w = mount(OverviewView);
    await flushPromises();
    expect(w.find('[aria-label="Usage"]').text()).toContain("450");
    expect(w.find('[aria-label="Cost"]').text()).toContain("$0.30");
    expect(w.find('[aria-label="Runs"]').text()).toContain("1 working");
    expect(w.findAll(".heat-cell.lvl-4")).toHaveLength(1);
    expect(w.find(".model-name").text()).toBe("big");
    expect(w.findAll(".bar")).toHaveLength(2);
    await w.findAll(".seg-btn").find((b) => b.text() === "Cost")!.trigger("click");
    expect(w.find(".chart-head h2").text()).toBe("Daily cost");
  });

  it("says so when nothing was recorded", async () => {
    Api.usage.mockResolvedValue({ ...usage([day("2026-12-09", 0)]), models: [], totals: { calls: 0, tokens_in: 0, tokens_out: 0, cached_tokens: 0, billed: 0, plan: 0 } });
    Api.runs.mockResolvedValue([]);
    const w = mount(OverviewView);
    await flushPromises();
    expect(w.text()).toContain("No model use recorded yet");
  });
});
