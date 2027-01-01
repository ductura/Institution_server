import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  BASE,
  collisions,
  exitCode,
  GUARDS,
  openPrs,
  prFiles,
  report,
  runGuard,
  runGuards,
  type Guard,
  type World,
} from "./index.ts";

const MINE = "db/main/migrations/20270101000000_mine.sql";
const THEIRS = "db/main/migrations/20270101000000_theirs.sql";

/** A world where everything answers and nothing is wrong. */
function world(change: Partial<World> = {}): World {
  return {
    node: () => Promise.resolve({ code: 0, output: "" }),
    api: () => Promise.resolve([]),
    base: "a".repeat(40),
    branch: "claude/mine",
    addedMigrations: () => Promise.resolve([MINE]),
    databaseProblem: () => Promise.resolve(null),
    ...change,
  };
}

/** gh with one open pull request per entry: its branch and its files. */
const github =
  (prs: Record<number, { branch: string; files: string[] }>) =>
  (path: string): Promise<unknown> => {
    const number = /pulls\/(\d+)\/files/u.exec(path)?.[1];
    return Promise.resolve(
      number === undefined
        ? Object.entries(prs).map(([n, { branch }]) => ({
            number: Number(n),
            head: { ref: branch },
          }))
        : (prs[Number(number)]?.files ?? []).map((filename) => ({ filename, status: "added" })),
    );
  };

const byKind = (kind: Guard["run"]["kind"]): Guard =>
  GUARDS.find(({ run }) => run.kind === kind) as Guard;
const database = GUARDS.find(({ needs }) => needs === "database") as Guard;

describe("the list of guards", () => {
  it("names only files that exist, so a renamed test cannot drop out silently", () => {
    for (const { run } of GUARDS) {
      const files =
        run.kind === "vitest"
          ? run.files
          : run.kind === "node"
            ? run.args.filter((arg) => /\.(ts|mjs)$/u.test(arg))
            : [];
      for (const file of files)
        expect(existsSync(fileURLToPath(new URL(`../../${file}`, import.meta.url))), file).toBe(
          true,
        );
    }
  });

  it("marks every guard of the database projects as needing the database", () => {
    for (const { name, needs, run } of GUARDS)
      if (run.kind === "vitest")
        expect(needs === "database", name).toBe(
          ["database", "integration-pg"].includes(run.project),
        );
  });
});

describe("runGuard", () => {
  it("fails with the output of the check", async () => {
    const node = () => Promise.resolve({ code: 1, output: "expected 2 to be 3" });
    expect(await runGuard(byKind("vitest"), world({ node }))).toEqual({
      state: "pad",
      detail: "expected 2 to be 3",
    });
  });

  it("compares the migrations with the full SHA of origin/main", async () => {
    const calls: (readonly string[])[] = [];
    const node = (args: readonly string[]) => {
      calls.push(args);
      return Promise.resolve({ code: 0, output: "" });
    };
    const ledger = GUARDS.find(({ run }) => run.kind === "node" && run.args.includes(BASE));
    await runGuard(ledger as Guard, world({ node }));
    expect(calls).toEqual([["scripts/db/migrations-ledger.ts", "--base", "a".repeat(40)]]);
  });

  it("does not run a check without its database, and does not call it a pass", async () => {
    let ran = false;
    const node = () => {
      ran = true;
      return Promise.resolve({ code: 0, output: "" });
    };
    const databaseProblem = () => Promise.resolve("baza ne odgovara");
    const outcome = await runGuard(database, world({ node, databaseProblem }));
    expect(outcome).toEqual({ state: "nije izvedeno", detail: "baza ne odgovara" });
    expect(ran).toBe(false);
    expect((await runGuard(database, world())).state).toBe("prolaz");
  });

  it("does not compare with a main that this clone does not have", async () => {
    for (const kind of ["node", "open-prs"] as const)
      expect((await runGuard(byKind(kind), world({ base: null }))).state).toBe("nije izvedeno");
  });

  it("finds a migration number that another open pull request uses", async () => {
    const api = github({ 7: { branch: "claude/theirs", files: ["README.md", THEIRS] } });
    expect(await runGuard(byKind("open-prs"), world({ api }))).toEqual({
      state: "pad",
      detail: `${MINE} ima isti broj kao ${THEIRS} iz #7`,
    });
  });

  it("does not compare the branch with its own pull request", async () => {
    const api = github({ 7: { branch: "claude/mine", files: [THEIRS] } });
    expect((await runGuard(byKind("open-prs"), world({ api }))).state).toBe("prolaz");
  });

  it("says that GitHub did not answer instead of reporting no collision", async () => {
    const api = () => Promise.reject(new Error("HTTP 403\nmore"));
    expect(await runGuard(byKind("open-prs"), world({ api }))).toEqual({
      state: "nije izvedeno",
      detail: "GitHub ne odgovara: HTTP 403",
    });
  });
});

describe("collisions", () => {
  it("allows the same file in both and the same number in another database", () => {
    const files = [MINE, "db/logs/migrations/20270101000000_mine.sql", "docs/20270101000000_x.md"];
    expect(collisions([MINE], [{ pr: 7, files }])).toEqual([]);
  });
});

describe("the open pull requests", () => {
  it("reads every page", async () => {
    const api = (path: string) => {
      const page = Number(/&page=(\d+)/u.exec(path)?.[1]);
      return Promise.resolve(
        Array.from({ length: page === 1 ? 100 : 1 }, (_, i) => ({
          number: page * 1000 + i,
          head: { ref: "b" },
        })),
      );
    };
    expect(await openPrs(api)).toHaveLength(101);
  });

  it("leaves out removed files and rejects an answer that is not a list", async () => {
    const api = () => Promise.resolve([{ filename: THEIRS, status: "removed" }]);
    expect(await prFiles(api, 7)).toEqual([]);
    await expect(prFiles(() => Promise.resolve({ message: "no" }), 7)).rejects.toThrow("list");
  });
});

describe("the report", () => {
  it("fails only on a failure and names what did not run", async () => {
    const skipped = await runGuards(world({ databaseProblem: () => Promise.resolve("nema baze") }));
    expect(exitCode(skipped)).toBe(0);
    expect(report(skipped)).toContain("NIJE IZVEDENO  odjava nad pravom bazom (T5): nema baze");
    expect(report(skipped)).toContain("nije izvedeno 1 (to nije prolaz)");
  });

  it("counts a guard that throws as failed", async () => {
    const node = () => Promise.reject(new Error("spawn failed"));
    const results = await runGuards(world({ node }));
    expect(exitCode(results)).toBe(1);
    expect(report(results)).toContain("spawn failed");
  });
});
