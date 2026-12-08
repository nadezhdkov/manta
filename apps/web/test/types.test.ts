import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RUN_STATUSES, TASK_STATUSES } from "../src/api/types.ts";

// The browser code cannot import the contracts (they use Node), so the status lists are copied; this keeps them equal.
const source = readFileSync(new URL("../../../packages/contracts/src/status.ts", import.meta.url), "utf8");
const listOf = (name: string): string[] => {
  const block = source.match(new RegExp(`export const ${name} = z\\.enum\\(\\[([^\\]]*)\\]`))?.[1] ?? "";
  return [...block.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!);
};

describe("status lists", () => {
  it("match the contracts", () => {
    expect([...RUN_STATUSES]).toEqual(listOf("RunStatus"));
    expect([...TASK_STATUSES]).toEqual(listOf("TaskStatus"));
  });
});
