// SRV-CI-SHARD-PO-VREMENU: split the vitest files of one project across the
// legs of the checks job by measured time instead of by file count.
//
// Plan: every file costs its measured time (shard-timings.json, median ms of
// the measured runs) plus a fixed import overhead; files go, slowest first,
// to the leg with the least load (greedy, deterministic: ties by name and
// leg). A reserved leg (--reserve) starts with a fixed load, and a leg can
// start with the measured time of other work it runs (`initial`). A
// file the table does not know costs the median, so a new test still runs
// on exactly one leg. Every file is on exactly one leg by construction, and
// the plan checks it before it prints anything.
//
// This file, shard-plan.ts (the command) and shard-timings.json sit in .github/workflows/ (GitHub reads
// only *.yml and *.yaml there). Not built.
//
// Usage (shard-plan.ts): node shard-plan.ts <project> <leg i/n> [--reserve 3,4]
//   prints the files of that project on the leg, one per line, relative to the repo root.
//   unit and integration are planned together (job checks); database and
//   integration-pg together (job database, CI-BRZ-SRV-SHARD), each leg starting
//   with the measured time of its pgTAP files (native-db.ts splits those by SHARD).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { listTestFiles, shardTestFiles } from "../../scripts/db/index.ts";

// Import and startup cost per file that the test time does not show.
export const FILE_OVERHEAD_MS = 150;
// Not used by ci.yml since SRV-CI-BRZINA (#1046): the property tests have their own leg,
// svojstveni, and ci.yml calls shard-plan.ts without --reserve (scripts/ci/workflow.test.ts
// checks it). Kept, with its tests in scripts/ci/shard-plan.test.ts, for a leg that again
// runs other work beside its share: the load such a leg starts with. 170_000 was measured
// for the property tests beside legs 3 and 4 (8 CI runs, 29 Nov).
export const RESERVED_LOAD_MS = 170_000;
// A file this slow keeps a leg's CPU busy for a long time; tests that run beside
// it get slow too and can pass their testTimeout (CI run 45938010744, dynamic-load
// beside check-breaking). Such files go on different legs while there are legs
// without one.
export const HEAVY_FILE_MS = 20_000;

export function plan(
  files: readonly string[],
  timings: Readonly<Record<string, number>>,
  legCount: number,
  reserved: readonly number[] = [],
  initial: readonly number[] = [],
): string[][] {
  if (!Number.isInteger(legCount) || legCount < 1) throw new Error("legCount");
  const unique = [...new Set(files)].sort();
  const valid = (ms: number | undefined): ms is number =>
    ms !== undefined && Number.isFinite(ms) && ms >= 0;
  const known = unique
    .map((file) => timings[file])
    .filter(valid)
    .sort((a, b) => a - b);
  const median = known[Math.floor(known.length / 2)] ?? 0;
  const cost = (file: string): number => {
    const ms = timings[file];
    return (valid(ms) ? ms : median) + FILE_OVERHEAD_MS;
  };
  if (initial.length > legCount || !initial.every((ms) => Number.isFinite(ms) && ms >= 0)) {
    throw new Error("initial");
  }
  const load: number[] = Array.from(
    { length: legCount },
    (_, i) => (reserved.includes(i + 1) ? RESERVED_LOAD_MS : 0) + (initial[i] ?? 0),
  );
  const heavy: number[] = Array.from({ length: legCount }, () => 0);
  const legs: string[][] = Array.from({ length: legCount }, () => []);
  const order = [...unique].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1));
  for (const file of order) {
    const isHeavy = cost(file) >= HEAVY_FILE_MS;
    // A heavy file first compares the number of heavy files on a leg, then load.
    const rank = (i: number): [number, number] => [isHeavy ? (heavy[i] ?? 0) : 0, load[i] ?? 0];
    let best = 0;
    for (let i = 1; i < legCount; i++) {
      const [ha, la] = rank(i);
      const [hb, lb] = rank(best);
      if (ha < hb || (ha === hb && la < lb)) best = i;
    }
    legs[best]?.push(file);
    load[best] = (load[best] ?? 0) + cost(file);
    if (isHeavy) heavy[best] = (heavy[best] ?? 0) + 1;
  }
  const all = legs.flat().sort();
  if (all.length !== unique.length || all.some((file, i) => file !== unique[i])) {
    throw new Error("shard plan does not cover every file exactly once");
  }
  return legs.map((leg) => leg.sort());
}

/**
 * The measured time of the files each leg already runs beside its planned
 * share (the pgTAP files native-db.ts gives that leg), in ms; a file the
 * table does not know costs the median of the known ones.
 */
export function legLoads(
  legs: readonly (readonly string[])[],
  timings: Readonly<Record<string, number>>,
): number[] {
  const known = Object.values(timings)
    .filter((ms) => Number.isFinite(ms) && ms >= 0)
    .sort((a, b) => a - b);
  const median = known[Math.floor(known.length / 2)] ?? 0;
  return legs.map((leg) =>
    leg.reduce((sum, file) => {
      const ms = timings[file];
      return sum + (ms !== undefined && Number.isFinite(ms) && ms >= 0 ? ms : median);
    }, 0),
  );
}

// The projects of one job are planned together, so its legs balance over the
// whole of them (they run one after the other on the same leg): unit plus
// integration in checks, database plus integration-pg in database. A database
// leg also runs its pgTAP files (native-db.ts, SHARD), so it starts with their
// measured time (CI-BRZ-SRV-SHARD).
export const GROUPS: Record<string, { projects: string[]; pgtap: boolean }> = {
  unit: { projects: ["unit", "integration"], pgtap: false },
  integration: { projects: ["unit", "integration"], pgtap: false },
  database: { projects: ["database", "integration-pg"], pgtap: true },
  "integration-pg": { projects: ["database", "integration-pg"], pgtap: true },
};

/**
 * The legs of the job `project` belongs to, `total` legs: for each leg, the
 * files of each project of the job (relative to the repository root).
 */
export function jobLegs(
  project: string,
  total: number,
  reserved: readonly number[] = [],
): Record<string, string[]>[] {
  const group = GROUPS[project];
  if (group === undefined) throw new Error(`unknown project ${project}`);
  const here = dirname(fileURLToPath(import.meta.url));
  const root = join(here, "..", "..");
  // Run by node itself: on Windows pnpm is a .cmd file, which execFileSync cannot start.
  const vitest = join(root, "node_modules/vitest/vitest.mjs");
  const table = JSON.parse(readFileSync(join(here, "shard-timings.json"), "utf8")) as Record<
    string,
    Record<string, number>
  >;
  const timings: Record<string, number> = {};
  const files: string[] = [];
  for (const name of group.projects) {
    const listed: { file: string }[] = JSON.parse(
      execFileSync(process.execPath, [vitest, "list", "--filesOnly", "--json", "--project", name], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
    if (listed.length === 0) throw new Error(`no test files in project ${name}`);
    // vitest takes a path as a substring filter: a path inside another would run that file twice.
    const paths = listed.map((entry) => relative(root, entry.file).split("\\").join("/"));
    for (const path of paths) {
      const inside = paths.find((other) => other !== path && other.includes(path));
      if (inside) throw new Error(`${path} is a substring of ${inside}; vitest would run both`);
    }
    for (const entry of listed) {
      const key = `${name}:${relative(root, entry.file).split("\\").join("/")}`;
      files.push(key);
      const ms = table[name]?.[key.slice(name.length + 1)];
      if (ms !== undefined) timings[key] = ms;
    }
  }
  const initial = group.pgtap
    ? legLoads(shardTestFiles(listTestFiles(root), total), table["pgtap"] ?? {})
    : [];
  return plan(files, timings, total, reserved, initial).map((leg) => {
    const byProject: Record<string, string[]> = {};
    for (const name of group.projects) {
      const prefix = `${name}:`;
      byProject[name] = leg
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length));
    }
    return byProject;
  });
}
