import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  FILE_OVERHEAD_MS,
  HEAVY_FILE_MS,
  jobLegs,
  legLoads,
  plan,
  RESERVED_LOAD_MS,
} from "../../.github/workflows/index.ts";
import { listTestFiles, shardTestFiles } from "../db/index.ts";

const planner = plan;

const files = Array.from({ length: 60 }, (_, i) => `server/a${String(i).padStart(2, "0")}.test.ts`);
const timings = Object.fromEntries(files.map((file, i) => [file, ((i * 7919) % 5000) + 10]));
const load = (leg: string[], table: Record<string, number>) =>
  leg.reduce((sum, file) => sum + (table[file] ?? 0) + FILE_OVERHEAD_MS, 0);

describe("shard plan of the checks job", () => {
  it("puts every file on exactly one leg, with or without reserved legs", () => {
    for (const reserved of [[], [3, 4]]) {
      const legs = planner(files, timings, 4, reserved);
      expect(legs).toHaveLength(4);
      expect(legs.flat().sort()).toEqual([...files].sort());
    }
  });

  it("is deterministic, whatever the order of the listed files", () => {
    expect(planner([...files].reverse(), timings, 4, [3, 4])).toEqual(
      planner(files, timings, 4, [3, 4]),
    );
  });

  it("balances by time, not by count: one slow file does not share a leg with half the rest", () => {
    const skewed = { ...timings, [files[0] as string]: 200_000 };
    const legs = planner(files, skewed, 4);
    const slow = legs.find((leg) => leg.includes(files[0] as string)) as string[];
    expect(slow.length).toBeLessThan(files.length / 4);
    const loads = legs.map((leg) => load(leg, skewed));
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(200_000 + FILE_OVERHEAD_MS);
  });

  it("gives the legs that also run the property tests less work", () => {
    const legs = planner(files, timings, 4, [3, 4]);
    const [a, b, c, d] = legs.map((leg) => load(leg, timings)) as [number, number, number, number];
    expect(c + RESERVED_LOAD_MS).toBeGreaterThan(a - 5000);
    expect(c).toBeLessThan(a);
    expect(d).toBeLessThan(b);
  });

  it("keeps heavy files on different legs while there are legs without one", () => {
    const heavy = files.slice(0, 4);
    const table = {
      ...timings,
      ...Object.fromEntries(heavy.map((f, i) => [f, HEAVY_FILE_MS + i * 1000])),
    };
    for (const reserved of [[], [3, 4]]) {
      const legs = planner(files, table, 4, reserved);
      for (const leg of legs) expect(leg.filter((f) => heavy.includes(f))).toHaveLength(1);
    }
  });

  it("still runs a file the timing table does not know, once", () => {
    const fresh = "server/brand-new.test.ts";
    const legs = planner([...files, fresh], timings, 4, [3, 4]);
    expect(legs.flat().filter((file) => file === fresh)).toHaveLength(1);
  });

  it("handles fewer files than legs and rejects a bad leg count", () => {
    expect(planner(files.slice(0, 2), timings, 4).flat().sort()).toEqual(files.slice(0, 2).sort());
    expect(() => planner(files, timings, 0)).toThrow();
  });
});

// CI-BRZ-SRV-SHARD: the database job plans database plus integration-pg by time,
// each leg starting with the measured time of its pgTAP files.
describe("shard plan of the database job", () => {
  const ROOT = resolve(import.meta.dirname, "../..");
  // Run by node itself: on Windows pnpm is a .cmd file, which execFileSync cannot start.
  const VITEST = resolve(ROOT, "node_modules/vitest/vitest.mjs");
  const TABLE = JSON.parse(
    readFileSync(resolve(ROOT, ".github/workflows/shard-timings.json"), "utf8"),
  ) as Record<string, Record<string, number>>;

  it("a leg that starts loaded gets less of the planned work", () => {
    const legs = planner(files, timings, 3, [], [60_000, 0, 30_000]);
    expect(legs.flat().sort()).toEqual([...files].sort());
    const [a, b, c] = legs.map((leg) => load(leg, timings)) as [number, number, number];
    expect(a).toBeLessThan(c);
    expect(c).toBeLessThan(b);
    // The totals with the starting load end close together (within the slowest file).
    const totals = [a + 60_000, b, c + 30_000];
    expect(Math.max(...totals) - Math.min(...totals)).toBeLessThanOrEqual(5000 + FILE_OVERHEAD_MS);
    expect(() => planner(files, timings, 2, [], [1, 2, 3])).toThrow();
    expect(() => planner(files, timings, 2, [], [Number.NaN])).toThrow();
    expect(() => planner(files, timings, 2, [], [-1])).toThrow();
  });

  it("counts a leg's measured files, an unknown one at the median", () => {
    const table = { a: 1000, b: 3000, c: 2000 };
    expect(legLoads([["a", "b"], ["c"], []], table)).toEqual([4000, 2000, 0]);
    expect(legLoads([["a", "new"]], table)).toEqual([3000]);
  });

  it("starts each leg with the measured time of its pgTAP files", () => {
    // A new file the table does not know yet costs the median, so this holds without a refresh.
    const loads = legLoads(shardTestFiles(listTestFiles(`${ROOT}/`), 3), TABLE["pgtap"] ?? {});
    expect(loads).toHaveLength(3);
    for (const ms of loads) expect(ms).toBeGreaterThan(0);
  });

  it("runs every database and integration-pg file exactly once over the three legs", () => {
    const legs = jobLegs("database", 3);
    expect(legs).toHaveLength(3);
    for (const project of ["database", "integration-pg"]) {
      const listed = (
        JSON.parse(
          execFileSync(
            process.execPath,
            [VITEST, "list", "--filesOnly", "--json", "--project", project],
            { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
          ),
        ) as { file: string }[]
      ).map((entry) => relative(ROOT, entry.file).split("\\").join("/"));
      const mine = legs.map((leg) => leg[project] ?? []);
      for (const leg of mine) expect(leg.length, project).toBeGreaterThan(0);
      expect(mine.flat().sort(), project).toEqual([...listed].sort());
    }
  }, 120_000);
});
