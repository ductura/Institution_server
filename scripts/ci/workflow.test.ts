import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { DATABASES } from "../db/index.ts";
import { DEFAULT_PORTS, EPHEMERAL_PORTS } from "../stack/index.ts";
import { jobsFor, POSTGRES_MAJOR } from "./index.ts";
import { LEFT_OUT, RECORD } from "./tested.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const CI = readFileSync(resolve(ROOT, ".github/workflows/ci.yml"), "utf8");
const SMOKE = readFileSync(resolve(ROOT, "db/tests/00-environment.sql"), "utf8");
const ALL_JOBS = ["scope", ...jobsFor("full")];
// The vitest projects split across the legs of a job matrix (vitest --shard).
const SHARD_ENV = "\n          SHARD: ${{ matrix.shard }}/${{ strategy.job-total }}\n";
const MATRIX = (legs: string) =>
  `\n      fail-fast: false\n      matrix:\n        shard: [${legs}]\n`;
// database runs three legs; checks runs the static leg and four test legs.
const LEGS: Readonly<Record<string, string>> = { database: "1, 2, 3" };
const LEG_NAME = /^ {4}name: .+ \(\$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\}\)$/;
// SRV-CI-UBRZANJE: the legs of checks, each test leg its own vitest shard i/n.
const STATIC_LEG = "provjere";
const PROPERTY_LEG = "svojstveni";
const TEST_LEGS = ["1/4", "2/4", "3/4", "4/4"];
// DOCS-CI-BRZO: the docs profile runs one leg, dokumenti; any other profile every leg.
const DOCS_LEG = "dokumenti";
// CI-NACRT-BRZO: a draft pull request runs one leg, provjere, and its ci-ok is always red.
const DRAFT_LEGS = [STATIC_LEG];
// CI-ISTI-SADRZAJ: a push to main with the tree its pull request passed on leaves out the test legs.
const TESTED_LEGS = [STATIC_LEG, PROPERTY_LEG];
const FULL_LEGS = [STATIC_LEG, PROPERTY_LEG, ...TEST_LEGS];
const CHECKS_MATRIX = `\n      fail-fast: \${{ github.event_name == 'pull_request' && !startsWith(github.head_ref, 'vlak/') && !startsWith(github.head_ref, 'claude/arh-vlak-') }}\n      matrix:\n        leg: \${{ fromJSON(needs.scope.outputs.profile == 'docs' && '${JSON.stringify([DOCS_LEG])}' || needs.scope.outputs.profile == 'tested' && '${JSON.stringify(TESTED_LEGS).replaceAll(",", ", ")}' || github.event.pull_request.draft && '${JSON.stringify(DRAFT_LEGS)}' || '${JSON.stringify(FULL_LEGS).replaceAll(",", ", ")}') }}\n`;
const CHECKS_SHARD_ENV = "\n          SHARD: ${{ matrix.leg }}\n";
const CHECKS_LEG_NAME = /^ {4}name: Provjere i testovi \(\$\{\{ matrix\.leg \}\}\)$/;
// pnpm test:database as its two vitest runs, each with the files the time-based plan
// gives the leg (CI-BRZ-SRV-SHARD, was vitest --shard by file count); an empty plan fails.
const DATABASE_TESTS =
  /\n {8}run: \|\n {10}mapfile -t DATABASE < <\(node \.github\/workflows\/shard-plan\.ts database "\$SHARD"\)\n {10}mapfile -t PG < <\(node \.github\/workflows\/shard-plan\.ts integration-pg "\$SHARD"\)\n {10}\[ "\$\{#DATABASE\[@\]\}" -gt 0 \]\n {10}\[ "\$\{#PG\[@\]\}" -gt 0 \]\n {10}pnpm exec vitest run --project database "\$\{DATABASE\[@\]\}"\n {10}pnpm test:integration:pg "\$\{PG\[@\]\}"\n/;

/** The text of one top-level job, up to the next job. */
function job(name: string): string {
  const start = CI.indexOf(`\n  ${name}:\n`);
  expect(start, `job ${name}`).toBeGreaterThan(0);
  const next = CI.slice(start + 1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  return next < 0 ? CI.slice(start) : CI.slice(start, start + 1 + next);
}

// CI-BRZINA: a newer push to a pull request or the migration base cancels the
// older run; a push to main never. The runs of ci.yml on main share one group
// (one runs, only the newest waits); each main run of verapdf.yml has its own.
const CI_GROUP = "ci-${{ github.ref }}";
const VERAPDF_GROUP =
  "verapdf-${{ github.event_name == 'pull_request' && github.ref || github.ref == 'refs/heads/migracija/kopija-ductus-backend' && github.ref || github.run_id }}";
const CONCURRENCY = (group: string) =>
  `\nconcurrency:\n  group: ${group}\n  cancel-in-progress: \${{ github.event_name == 'pull_request' || github.ref == 'refs/heads/migracija/kopija-ductus-backend' }}\n`;

describe("concurrency", () => {
  it("cancels older pull request and migration base runs, never a running one on main", () => {
    const verapdf = readFileSync(resolve(ROOT, ".github/workflows/verapdf.yml"), "utf8");
    for (const [group, text] of [
      [CI_GROUP, CI],
      [VERAPDF_GROUP, verapdf],
    ] as const) {
      expect(text).toContain(CONCURRENCY(group));
      expect([...text.matchAll(/^concurrency:/gm)]).toHaveLength(1);
      expect(text).not.toMatch(/cancel-in-progress:.*refs\/heads\/main/);
    }
  });
});

// CI-MAIN-JEDAN: ci.yml skips a push to main that a newer one overtakes. The checks that compare
// a push with an earlier commit must not be skipped, so they have a workflow of their own.
describe("migrations-main.yml", () => {
  type Step = {
    name?: string;
    id?: string;
    uses?: string;
    if?: string;
    run?: string;
    env?: Record<string, string>;
  };
  const source = readFileSync(resolve(ROOT, ".github/workflows/migrations-main.yml"), "utf8");
  const workflow = parse(source) as {
    on: unknown;
    permissions: unknown;
    defaults: unknown;
    jobs: Record<string, { if?: string; needs?: string; steps: Step[] }>;
  };
  const commands = workflow.jobs["migrations"]!.steps.filter((step) => step.run !== undefined);
  const LEDGER_STEP = "Knjiga migracija (D-91)";
  const [baseStep, ledger, , history] = commands as [Step, Step, Step, Step];

  it("runs for every push to main: no path filter, no condition, no group", () => {
    expect(workflow.on).toEqual({ push: { branches: ["main"] } });
    expect(source).not.toMatch(/^\s*(?:concurrency|if|continue-on-error|paths(?:-ignore)?):/m);
    expect(Object.keys(workflow.jobs)).toEqual(["migrations"]);
    expect(workflow.jobs["migrations"]!.needs).toBeUndefined();
    expect(source).toContain("persist-credentials: false");
  });

  it("reads the code and the list of runs, and writes nothing", () => {
    expect(workflow.permissions).toEqual({ contents: "read", actions: "read" });
    expect([...source.matchAll(/permissions:/g)]).toHaveLength(1);
    expect(source).not.toMatch(/secrets\.|gh api [^\n]*(?:-X|--method|-f |-F )/);
    expect([...source.matchAll(/github\.token/g)]).toHaveLength(1);
  });

  it("runs every command of ci.yml that compares with the commit before the push, unchanged", () => {
    const ci = parse(CI) as { jobs: Record<string, { steps?: Step[] }>; defaults: unknown };
    const comparing = Object.values(ci.jobs)
      .flatMap((entry) => entry.steps ?? [])
      .filter((step) => JSON.stringify(step).includes("github.event.before"))
      .map(({ if: _leg, ...step }) => ({
        ...step,
        env: Object.fromEntries(
          Object.entries(step.env ?? {}).map(([name, value]) => [
            name,
            value.replace("github.event.before", "steps.base.outputs.sha"),
          ]),
        ),
      }));
    expect(comparing.map((step) => step.name)).toEqual([
      LEDGER_STEP,
      "Squawk lint novih migracija",
    ]);
    expect(baseStep.id).toBe("base");
    expect(commands.slice(1, 3)).toEqual(comparing);
    expect(commands).toHaveLength(4);
    expect(Object.entries(history.env!)).toEqual([["BASE", "${{ steps.base.outputs.sha }}"]]);
    expect(workflow.defaults).toEqual(ci.defaults);
    for (const { uses } of workflow.jobs["migrations"]!.steps) {
      if (uses !== undefined) expect(CI).toContain(uses);
    }
  });

  // Quick merges to main; the two steps run as GitHub runs them, over a real repository. Only the
  // list of runs is a stand-in for `gh`, and it goes through the step's own filter.
  describe("a bad migration merged to main", () => {
    const FIRST = "20261001000000_a.sql";
    const NEWEST = "20261003000000_c.sql";
    const LATE = "20261002000000_b.sql";
    const GOOD = "create table a ();\n";
    type Files = Readonly<Record<string, string | null>>;
    // What B merges, how a later commit repairs it, and the error in between.
    const cases: readonly (readonly [string, Files, Files, RegExp])[] = [
      [
        "a changed accepted migration, repaired by restoring it",
        { [FIRST]: "create table a (x int);\n" },
        { [FIRST]: GOOD },
        /was changed/,
      ],
      [
        "a migration below the newest, repaired by a new number",
        { [LATE]: "b\n" },
        { [LATE]: null, "20261005000000_b.sql": "b\n" },
        /is not above/,
      ],
    ];
    let dir = "";
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    const merge = (files: Files) => {
      for (const [name, body] of Object.entries(files)) {
        const file = join(dir, "db/main/migrations", name);
        if (body === null) rmSync(file);
        else writeFileSync(file, body);
      }
      execFileSync("node", ["scripts/db/migrations-ledger.ts", "--write"], { cwd: dir });
      git("add", "db");
      git("commit", "-q", "-m", "x");
      return git("rev-parse", "HEAD");
    };
    const bash = (step: Step, env: Readonly<Record<string, string>>) =>
      spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run!], {
        cwd: dir,
        encoding: "utf8",
        env: Object.fromEntries([
          ...Object.entries(process.env),
          ["PATH", `${join(dir, "bin")}:${process.env["PATH"]}`],
          ...Object.entries(env),
        ]) as NodeJS.ProcessEnv,
      });
    /** The base for the push `before`..`head`, when the runs of `passed` (newest first) succeeded. */
    const baseOf = (head: string, before: string, passed: readonly string[]) => {
      git("checkout", "-q", "--detach", head);
      const output = join(dir, "output");
      writeFileSync(output, "");
      const runs = `{"workflow_runs":[${passed.map((sha) => `{"head_sha":"${sha}"}`).join(",")}]}`;
      const result = bash(
        baseStep,
        Object.fromEntries([
          ["REPO", "o/r"],
          ["HEAD_SHA", head],
          ["PUSH_BEFORE", before],
          ["RUNS", runs],
          ["GITHUB_OUTPUT", output],
        ]),
      );
      expect(result.status, result.stderr).toBe(0);
      return readFileSync(output, "utf8").replace(/^sha=(.*)\n$/, "$1");
    };
    /** The first of the two ledger steps that fails, or the last one. */
    const check = (head: string, before: string, passed: readonly string[]) => {
      const base = baseOf(head, before, passed);
      const first = bash(
        ledger,
        Object.fromEntries([
          ["PUSH_BEFORE", base],
          ["EVENT_NAME", "push"],
          ["PR_BASE", ""],
        ]),
      );
      return first.status === 0 ? bash(history, Object.fromEntries([["BASE", base]])) : first;
    };

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "migrations-main-"));
      git("init", "-q");
      git("config", "user.email", "ci@example.test");
      git("config", "user.name", "CI");
      git("config", "commit.gpgsign", "false");
      git("remote", "add", "origin", dir);
      cpSync(resolve(ROOT, "scripts/db"), join(dir, "scripts/db"), { recursive: true });
      for (const { migrationsDir } of DATABASES) {
        mkdirSync(join(dir, migrationsDir), { recursive: true });
      }
      mkdirSync(join(dir, "bin"));
      const gh =
        '#!/usr/bin/env bash\n[ "$3" = --jq ] && [ -n "$RUNS" ] && jq -r "$4" <<< "$RUNS"\n';
      writeFileSync(join(dir, "bin/gh"), gh, { mode: 0o755 });
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    // B is absent from the list whether it failed, was cancelled or never ran ([skip ci]).
    it.each(cases)(
      "%s: red from B until the repair",
      (_name, bad, repair, error) => {
        const start = merge({ [FIRST]: GOOD });
        const a = merge({ [NEWEST]: "c\n" });
        const b = merge(bad);
        const c = merge({ "20261004000000_d.sql": "d\n" });
        const repaired = merge(repair);
        const next = merge({ "20261006000000_e.sql": "e\n" });
        const passed = [a, start];
        expect(check(a, start, [start]).status).toBe(0);
        for (const [head, before] of [
          [b, a],
          [c, b],
        ] as const) {
          const result = check(head, before, passed);
          expect(result.status).toBe(1);
          expect(result.stderr).toMatch(error);
        }
        expect(check(repaired, c, passed).status).toBe(0);
        expect(check(next, repaired, [repaired, ...passed]).status).toBe(0);
      },
      60_000,
    );

    // Review of #1995: B is good, but its run is late, cancelled or never started, so C is
    // compared with A. Without the history step all three are green, and stay hidden.
    it.each([
      ["adds a lower number", { [LATE]: "b\n" }, /is not above/, { [LATE]: null }],
      ["changes", { [NEWEST]: "x\n" }, /was changed/, { [NEWEST]: "c\n" }],
      ["removes", { [NEWEST]: null }, /was removed/, { [NEWEST]: "c\n" }],
    ] as const)(
      "a push that %s a migration of a push without a success: red until the repair",
      (_name, second, error, repair) => {
        const a = merge({ [FIRST]: GOOD });
        const b = merge({ [NEWEST]: "c\n" });
        const c = merge(second);
        const d = merge({ "20261004000000_d.sql": "d\n" });
        const repaired = merge(repair);
        expect(check(b, a, [a]).status).toBe(0);
        for (const [head, before] of [
          [c, b],
          [d, c],
        ] as const) {
          const result = check(head, before, [a]);
          expect(result.status).toBe(1);
          expect(result.stderr).toMatch(error);
        }
        expect(check(repaired, d, [a]).status).toBe(0);
        // The success of B, seen late, changes nothing.
        expect(check(c, b, [b, a]).status).toBe(1);
      },
      60_000,
    );

    it("stays red for a push that touches no migration", () => {
      const a = merge({ [FIRST]: GOOD });
      const b = merge({ [NEWEST]: "c\n" });
      const c = merge({ [LATE]: "b\n" });
      git("commit", "-q", "--allow-empty", "-m", "docs");
      expect(check(git("rev-parse", "HEAD"), c, [a]).status).toBe(1);
      git("checkout", "-q", "--detach", b);
      git("commit", "-q", "--allow-empty", "-m", "docs");
      expect(check(git("rev-parse", "HEAD"), b, [a]).status).toBe(0);
    }, 60_000);

    it("takes the newest success that is an ancestor, never itself or a later commit", () => {
      const a = merge({ [FIRST]: GOOD });
      const b = merge({ [NEWEST]: "c\n" });
      const c = merge({ "20261004000000_d.sql": "d\n" });
      const d = merge({ "20261005000000_e.sql": "e\n" });
      git("checkout", "-q", "--detach", a);
      const aside = merge({ "20261006000000_f.sql": "f\n" });
      const unknown = "f".repeat(40);
      expect(baseOf(c, b, [b, a])).toBe(b);
      expect(baseOf(c, b, [d, c, aside, unknown, a])).toBe(a);
      // The first run, and a list without any ancestor: the commit before the push.
      expect(baseOf(c, b, [])).toBe(b);
      expect(baseOf(c, b, [d, aside])).toBe(b);
    }, 60_000);

    it("is red when the runs cannot be read or the list holds no commit", () => {
      const head = merge({ [FIRST]: GOOD });
      const env = (runs: string) =>
        Object.fromEntries([
          ["REPO", "o/r"],
          ["HEAD_SHA", head],
          ["PUSH_BEFORE", head],
          ["RUNS", runs],
          ["GITHUB_OUTPUT", join(dir, "output")],
        ]);
      for (const runs of ["", "not json", '{"workflow_runs":[{"head_sha":"--all"}]}']) {
        expect(bash(baseStep, env(runs)).status, runs).not.toBe(0);
      }
    });
  });
});

// The pull_request path filter of verapdf.yml must cover every file its jobs depend on, or a
// change that breaks PDF/A export would not run the workflow on its pull request.
const VERAPDF_ENTRIES = [
  "server/tests/equality",
  "server/http/export/work-pdf.pg.integration.test.ts",
  "scripts/db/migrate-locked.ts",
  "tests/db/setup.ts",
  "vitest.config.ts",
  "spikes/pdf-a",
];
// Files the workflow reads without importing them: the database it starts and its configs.
const VERAPDF_UNIMPORTED = [
  "compose.yaml",
  "infra/postgres/Dockerfile",
  "tsconfig.json",
  "db/main",
];

const filesUnder = (path: string): string[] =>
  statSync(path).isDirectory()
    ? readdirSync(path).flatMap((name) => filesUnder(join(path, name)))
    : [path];

const importClosure = (entries: readonly string[]): string[] => {
  const seen = new Set<string>();
  const stack = entries
    .flatMap((entry) => filesUnder(resolve(ROOT, entry)))
    .filter((file) => file.endsWith(".ts"));
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
      const base = resolve(dirname(file), match[1]!);
      const target = [base, `${base}.ts`, join(base, "index.ts")].find(
        (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
      );
      if (target !== undefined) stack.push(target);
    }
  }
  return [...seen].map((file) => relative(ROOT, file).replaceAll("\\", "/"));
};

const matchesFilter = (file: string, pattern: string): boolean => {
  if (pattern.endsWith("/**")) return file.startsWith(pattern.slice(0, -2));
  if (pattern.includes("*")) {
    const [head, tail] = pattern.split("*");
    return !file.includes("/") && file.startsWith(head!) && file.endsWith(tail!);
  }
  return file === pattern;
};

describe("verapdf.yml", () => {
  const text = readFileSync(resolve(ROOT, ".github/workflows/verapdf.yml"), "utf8");
  const filter = [
    ...text
      .split("\n  pull_request:\n    paths:\n")[1]!
      .split("\n  push:\n")[0]!
      .matchAll(/^ {6}- "([^"]+)"$/gm),
  ].map((match) => match[1]!);

  it("uses a real isolated PostgreSQL 17 for the PDF authorization test without Docker", () => {
    expect(text).toContain("PGBIN: /usr/lib/postgresql/17/bin");
    expect(text).toContain("PGDG_KEY_FINGERPRINT: B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8");
    expect(text).toContain("signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc");
    expect(text).toContain("--auth-host=scram-sha-256");
    expect(text).toContain("listen_addresses=127.0.0.1");
    expect(text).toContain("db/main/local/migrator.sql");
    expect(text).toContain("role=ductus_migrator");
    expect(text).toContain(
      "pnpm test:integration:pg server/http/export/work-pdf.pg.integration.test.ts",
    );
    expect(text).not.toContain("docker compose up");
    expect(text).not.toContain("continue-on-error");
  });

  // ZEL-SRV-CI-PDF-PG: the PGDG install is the step of ci.yml job database, byte for byte, so
  // the pinned key fingerprint, signed-by and the one retry tested in pgdg-retry.test.ts hold
  // here too; the cluster starts before the test, and stops whatever the test did.
  it("installs PostgreSQL exactly as ci.yml and runs the test on that cluster", () => {
    type Step = { name?: string; run?: string; env?: Record<string, string>; if?: string };
    const stepsOf = (source: string, job: string) =>
      (parse(source) as { jobs: Record<string, { steps: Step[]; env?: Record<string, string> }> })
        .jobs[job]!;
    const install = "Instalacija PostgreSQL-a (PGDG)";
    const job = stepsOf(text, "verapdf");
    const names = job.steps.map((step) => step.name);
    const pick = (name: string) => job.steps.find((step) => step.name === name)!;
    expect(pick(install)).toEqual(stepsOf(CI, "database").steps.find((s) => s.name === install));
    expect(job.env?.PGBIN).toBe(stepsOf(CI, "database").env?.PGBIN);
    const order = [
      install,
      "Baza za migracije",
      "Provjera vlasnika i mentora u PostgreSQL-u",
      "Zaustavljanje izolirane baze",
    ].map((name) => names.indexOf(name));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const test = pick("Provjera vlasnika i mentora u PostgreSQL-u");
    expect(test.env?.DATABASE_URL).toBe(
      "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
    );
    expect(test.run).not.toMatch(/docker|db:provision|\|\| *true|exit 0/);
    expect(test.run!.indexOf("migrate-locked.ts")).toBeLessThan(
      test.run!.indexOf("pnpm test:integration:pg"),
    );
    expect(test.run).toContain('[ "$major" -eq 17 ]');
    expect(test.run).toContain('[ "$applied" -eq "$files" ]');
    expect(pick("Baza za migracije").run).toContain("-p 54329 -k $RUNNER_TEMP");
    expect(pick("Zaustavljanje izolirane baze").if).toBe("always()");
    expect(job.steps.some((step) => /docker compose|postgres-main/.test(step.run ?? ""))).toBe(
      false,
    );
  });

  it("runs on a pull request for every file its jobs import", () => {
    const closure = importClosure(VERAPDF_ENTRIES);
    expect(closure.length).toBeGreaterThan(100);
    expect(
      closure.filter((file) => !filter.some((pattern) => matchesFilter(file, pattern))),
    ).toEqual([]);
  });

  it("runs on a pull request for the database, the configs and itself", () => {
    for (const file of [
      ...VERAPDF_UNIMPORTED,
      "package.json",
      "pnpm-lock.yaml",
      ".github/workflows/verapdf.yml",
    ]) {
      expect(existsSync(resolve(ROOT, file)), file).toBe(true);
      const probe = statSync(resolve(ROOT, file)).isDirectory() ? `${file}/x.sql` : file;
      expect(
        filter.some((pattern) => matchesFilter(probe, pattern)),
        file,
      ).toBe(true);
    }
  });

  it("names only paths that exist", () => {
    for (const pattern of filter) {
      const fixed = pattern.replace(/\/\*\*$/, "");
      if (fixed.includes("*")) {
        expect(
          readdirSync(ROOT).some((name) => matchesFilter(name, pattern)),
          pattern,
        ).toBe(true);
      } else {
        expect(existsSync(resolve(ROOT, fixed)), pattern).toBe(true);
      }
    }
  });

  it("filters pull requests only, never pushes", () => {
    expect(text.split("\n  push:\n")[1]!.split("\npermissions:")[0]).not.toMatch(/paths/);
  });
});

describe("ci.yml", () => {
  it("has exactly the jobs ci-ok knows, plus ci-ok and the record that never runs", () => {
    const jobs = [...CI.split("\njobs:\n")[1]!.matchAll(/^ {2}([a-z][a-z0-9-]*):$/gm)].map(
      (match) => match[1],
    );
    expect(jobs).toEqual(["scope", "record", ...jobsFor("full"), "ci-ok"]);
    expect((parse(CI) as { jobs: Record<string, unknown> }).jobs["record"]).toEqual({
      if: false,
      permissions: {},
      uses: `./${RECORD}`,
    });
    expect(existsSync(resolve(ROOT, RECORD))).toBe(true);
  });

  describe("a push to main with the tree its pull request passed on", () => {
    type Step = { id?: string; if?: string; run?: string; env?: Record<string, string> };
    const scope = (
      parse(CI) as { jobs: Record<string, { outputs?: Record<string, string>; steps: Step[] }> }
    ).jobs["scope"]!;
    const step = scope.steps.find((entry) => entry.id === "tested")!;

    it("is asked about only there, and only on the first attempt", () => {
      expect(step.if).toBe(
        "github.event_name == 'push' && github.ref == 'refs/heads/main' && github.run_attempt == 1",
      );
      expect(step.env?.["SHA"]).toBe("${{ github.sha }}");
      expect(step.run).toContain('node scripts/ci/tested.ts >> "$GITHUB_OUTPUT"');
      expect(scope.outputs).toEqual({
        profile: "${{ steps.tested.outputs.profile || steps.classify.outputs.profile }}",
      });
    });

    it("leaves out exactly the test legs and the database job, by the names GitHub shows", () => {
      const legs = FULL_LEGS.filter((leg) => !TESTED_LEGS.includes(leg));
      const shards = LEGS["database"]!.split(", ");
      expect(LEFT_OUT).toEqual([
        ...legs.map((leg) => `Provjere i testovi (${leg})`),
        ...shards.map((shard) => `PostgreSQL i pgTAP (${shard}/${shards.length})`),
      ]);
      expect(jobsFor("tested")).toEqual(["checks"]);
    });
  });

  it("uses no runner context in expressions (not available in job env)", () => {
    expect(CI).not.toMatch(/\$\{\{\s*runner\./);
  });

  it("pins every action to a full commit SHA", () => {
    const uses = [...CI.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((match) => match[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses.filter((name) => name !== `./${RECORD}`))
      expect(action).toMatch(/^[a-z0-9-]+\/[a-z0-9-]+@[0-9a-f]{40}$/);
  });

  it("reads only, and never runs on pull_request_target", () => {
    expect(CI).not.toMatch(/pull_request_target|workflow_run|write-all|: write\b/);
    expect([...CI.matchAll(/permissions:/g)]).toHaveLength(4);
    expect(job("ci-ok")).toContain(
      "\n    permissions:\n      contents: read\n      actions: read\n",
    );
    expect(job("scope")).toContain(
      "\n    permissions:\n      contents: read\n      actions: read\n      pull-requests: read\n    outputs:",
    );
    expect(job("record")).toContain("\n    permissions: {}\n");
    expect(CI).toMatch(/^permissions:\n {2}contents: read\n(?! )/m);
    expect([...CI.matchAll(/persist-credentials: false/g)]).toHaveLength(4);
  });

  it("ci-ok always runs after every job and decides from protected main", () => {
    const ciOk = job("ci-ok");
    expect(ciOk).toContain(`needs: [${ALL_JOBS.join(", ")}]`);
    expect(ciOk).toMatch(/\n {4}if: always\(\)\n/);
    expect(ciOk).toContain("node scripts/ci/ci-ok.ts");
    expect(ciOk).toContain(
      `jq -e 'length == ${ALL_JOBS.length} and all(.[]; .result == "success")'`,
    );
    for (const name of ["scope", "ci-ok"]) {
      expect(job(name)).toContain(
        "ref: ${{ (github.event.pull_request.base.ref == 'main' || github.event.pull_request.base.ref == 'migracija/kopija-ductus-backend') && github.event.pull_request.base.sha || 'main' }}",
      );
    }
  });

  // CI-NACRT-BRZO (Daniel 22. 12. 2026): a draft runs only the quick checks and is
  // never green. The full run starts when it leaves draft, also on the same head.
  it("starts a run on every change of the draft state", () => {
    const on = (parse(CI) as { on: Record<string, unknown> }).on;
    expect(on["pull_request"]).toEqual({
      types: ["opened", "synchronize", "reopened", "ready_for_review", "converted_to_draft"],
    });
  });

  describe("the step of ci-ok, run as GitHub runs it", () => {
    type Step = { name?: string; run?: string; env?: Record<string, string> };
    const step = (parse(CI) as { jobs: Record<string, { steps: Step[] }> }).jobs[
      "ci-ok"
    ]!.steps.find((entry) => entry.name === "Zbirna provjera")!;
    const DRAFT_ERROR = "::error::nacrt: puni CI nije pokrenut";
    const needs = (database: string) =>
      JSON.stringify({
        scope: { result: "success", outputs: { profile: "full" } },
        checks: { result: "success", outputs: {} },
        database: { result: database, outputs: {} },
      });
    // An undefined event or draft state is a variable GitHub did not set.
    const run = (event: string | undefined, draft: string | undefined, database = "success") => {
      const env = Object.fromEntries([
        ...Object.entries(process.env),
        ["PROFILE", "full"],
        ["NEEDS", needs(database)],
        ["EVENT", event],
        ["DRAFT", draft],
      ]) as NodeJS.ProcessEnv;
      const args = ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run!];
      const result = spawnSync("bash", args, { cwd: ROOT, encoding: "utf8", env });
      expect(result.error).toBeUndefined();
      return { code: result.status, out: result.stdout + result.stderr };
    };

    it("takes the event and the draft state from GitHub", () => {
      expect(step.env?.["EVENT"]).toBe("${{ github.event_name }}");
      expect(step.env?.["DRAFT"]).toBe("${{ github.event.pull_request.draft }}");
    });

    it("is red on a draft, also when every job succeeded", () => {
      for (const database of ["success", "skipped"]) {
        const { code, out } = run("pull_request", "true", database);
        expect(code, database).toBe(1);
        expect(out, database).toContain(DRAFT_ERROR);
      }
    });

    it("is red when the draft state or the event is unknown", () => {
      for (const [event, draft] of [
        ["pull_request", ""],
        ["pull_request", "False"],
        ["pull_request", "false "],
        ["pull_request", undefined],
        ["", ""],
        [undefined, undefined],
      ] as const) {
        const { code, out } = run(event, draft);
        const label = `${event} ${draft}`;
        expect(code, label).toBe(1);
        expect(out, label).toContain(DRAFT_ERROR);
      }
    });

    it("outside draft and on a push still decides by the jobs alone", () => {
      for (const [event, draft] of [
        ["pull_request", "false"],
        ["push", ""],
      ] as const) {
        const green = run(event, draft);
        expect(green.code, green.out).toBe(0);
        for (const database of ["skipped", "failure", "cancelled"]) {
          const red = run(event, draft, database);
          expect(red.code, database).not.toBe(0);
          expect(red.out, database).not.toContain(DRAFT_ERROR);
        }
      }
    });
  });

  it("skips the database job only outside the full profile and on a draft", () => {
    const database = job("database");
    expect(database).toContain("needs: scope");
    expect(database).toMatch(
      /\n {4}if: needs\.scope\.outputs\.profile == 'full' && !github\.event\.pull_request\.draft\n/,
    );
    // checks always runs (ci-ok needs it as success); scope picks only its legs.
    expect(job("checks")).not.toMatch(/\n {4}if:/);
    expect([...job("checks").matchAll(/\n {4}needs:.*/g)].map((m) => m[0])).toEqual([
      "\n    needs: scope",
    ]);
    expect(job("scope")).toContain('node scripts/ci/scope.ts >> "$GITHUB_OUTPUT"');
  });

  // S-0.13 (DAN-726), review cxcrs17 and QA cxcqs17 finding 2: the database
  // job builds the migrated database and runs the migration tests against it;
  // checks run the integration project without a database, so it leaves them out.
  it("the database job applies every migration through the locked runner and runs the migration tests", () => {
    const database = job("database");
    const migrator = database.indexOf("-f db/main/local/migrator.sql");
    const migrate = database.indexOf(
      'node scripts/db/migrate-locked.ts --url "$DATABASE_URL?sslmode=disable&role=ductus_migrator"',
    );
    const count = database.indexOf('[ "$applied" -eq "$files" ]');
    const tests = database.search(DATABASE_TESTS);
    expect(migrator).toBeGreaterThan(database.indexOf("pg_prove"));
    expect(migrate).toBeGreaterThan(migrator);
    expect(count).toBeGreaterThan(migrate);
    expect(tests).toBeGreaterThan(count);
    expect(database).toContain('-o "-p 54329 -k $RUNNER_TEMP -c listen_addresses=127.0.0.1"');
    expect(database).toContain(
      "DATABASE_URL: postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
    );
    expect(database).toContain("run: pnpm install --frozen-lockfile");
    expect(job("checks")).not.toContain("test:database");
    const config = readFileSync(resolve(ROOT, "vitest.config.ts"), "utf8");
    expect(config).toContain('const DATABASE = "tests/db/**/*.integration.test.ts";');
    expect(config).toMatch(
      /name: "integration",\n\s+include: \[INTEGRATION\],\n\s+exclude: \[DATABASE, PG\],/,
    );
    expect(config).toMatch(/name: "database",\n\s+include: \[DATABASE\],/);
  });

  // S-1F-c (DAN-779): the logs database is provisioned and migrated in its own
  // cluster before the migration tests, which get its URL.
  it("the database job brings up the logs database through the locked runner before the migration tests", () => {
    const database = job("database");
    // wal_level=logical: the replication test of the chain base (DAN-868-1a).
    const cluster = database.indexOf(
      '-o "-p 54330 -k $RUNNER_TEMP -c listen_addresses=127.0.0.1 -c wal_level=logical"',
    );
    const bootstrap = database.indexOf("-f db/logs/local/migrator.sql");
    const migrate = database.indexOf(
      'node scripts/db/migrate-locked.ts --database logs --url "$LOGS_DATABASE_URL?sslmode=disable&role=ductus_logs_migrator"',
    );
    const count = database.indexOf("find db/logs/migrations -maxdepth 1 -name '*.sql'");
    const tests = database.search(DATABASE_TESTS);
    expect(cluster).toBeGreaterThan(database.indexOf('[ "$applied" -eq "$files" ]'));
    expect(bootstrap).toBeGreaterThan(cluster);
    expect(migrate).toBeGreaterThan(bootstrap);
    expect(count).toBeGreaterThan(migrate);
    expect(tests).toBeGreaterThan(count);
    const testStep = database.slice(database.indexOf("- name: Testovi migracija"), tests);
    expect(testStep).toContain(
      "LOGS_DATABASE_URL: postgres://ductus:ductus-logs-local-only@127.0.0.1:54330/ductus_logs",
    );
  });

  // S-1F-c a2 (DAN-779): the legal database is created, provisioned and
  // migrated in the main cluster after the main migrations, before the tests.
  it("the database job brings up the legal database through the locked runner before the migration tests", () => {
    const database = job("database");
    const create = database.indexOf("-f db/legal/local/create-database.sql");
    const bootstrap = database.indexOf("-f db/legal/local/migrator.sql");
    const migrate = database.indexOf(
      'node scripts/db/migrate-locked.ts --database legal --url "$LEGAL_DATABASE_URL?sslmode=disable&role=ductus_legal_migrator"',
    );
    const count = database.indexOf("find db/legal/migrations -maxdepth 1 -name '*.sql'");
    const tests = database.search(DATABASE_TESTS);
    expect(create).toBeGreaterThan(database.indexOf("-f db/main/local/app-login.sql"));
    expect(bootstrap).toBeGreaterThan(create);
    expect(migrate).toBeGreaterThan(bootstrap);
    expect(count).toBeGreaterThan(migrate);
    expect(tests).toBeGreaterThan(count);
  });

  // SRV-CI-VS1-PORT: a listener inside the ephemeral range can find its port
  // held by an outgoing connection of the same job (runs 45839389209 and
  // 45841997971: the old default port already taken). The VS-1 steps use the stack
  // default, which lies below that range, and name it nowhere else.
  it("the database job runs the VS-1 stack on its default PostgreSQL port, outside the ephemeral range", () => {
    const database = job("database");
    const port = DEFAULT_PORTS.postgres;
    expect(port < EPHEMERAL_PORTS.from || port > EPHEMERAL_PORTS.to).toBe(true);
    expect(database).toContain(`@127.0.0.1:${port}/ductura" -tAc 'SELECT 1'`);
    expect(database).toContain(`for port in ${port} 4100 4180 4191`);
    expect(database).not.toContain("54360");
  });

  // ZEL-SRV-PGCTL: `pg_ctl: could not start server` names no reason; the job
  // prints the last lines of every postmaster log of it when it fails.
  it("the database job prints the postmaster logs of every cluster when it fails", () => {
    const database = job("database");
    const step = database.slice(database.indexOf("- name: Dijagnostika PostgreSQL-a"));
    expect(step).toMatch(/if: failure\(\)/);
    for (const log of ["pg.log", "main.log", "logs.log", "native.log", ".stack/vs1/postgres.log"]) {
      expect(step.slice(0, step.indexOf("\n      #"))).toContain(log);
    }
    expect(step).toContain("tail -n 100");
  });

  // S-1F-d (DAN-797): the pgTAP of every database runs in the database job,
  // which ci-ok requires on the full profile, after that database is migrated,
  // with nothing that would let the step fail without failing the job.
  it("the database job runs the pgTAP of every database after its migration, gating ci-ok", () => {
    const database = job("database");
    const scripts = (
      JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    expect(database).not.toMatch(/continue-on-error|\|\| true|set \+e/);
    expect(jobsFor("full")).toContain("database");
    expect(job("ci-ok")).toContain("database");
    const migrated: Record<string, string> = {
      main: "pnpm db:up:native",
      logs: "find db/logs/migrations -maxdepth 1 -name '*.sql'",
      legal: "find db/legal/migrations -maxdepth 1 -name '*.sql'",
    };
    for (const entry of DATABASES) {
      const script = entry.name === "main" ? "test:db:native" : `test:db:${entry.name}`;
      const run = database.search(
        new RegExp(`\\n {8}run: PATH="\\$PGBIN:\\$PATH" pnpm ${script}\\n`),
      );
      expect(run, entry.name).toBeGreaterThan(database.lastIndexOf(migrated[entry.name]!));
      const step = database.slice(database.lastIndexOf("\n      - ", run), run);
      expect(step, entry.name).not.toMatch(/\n {8}if:/);
      if (entry.name !== "main") {
        expect(scripts[script]).toBe(`node scripts/db/pgtap.ts ${entry.name}`);
        expect(step).toContain(`PGDATABASE: ${entry.database}`);
        expect(step).toContain(`PGPORT: "${entry.service === "postgres-logs" ? 54330 : 54329}"`);
      }
    }
  });

  it("checks run every repository check and test project", () => {
    const checks = job("checks");
    for (const script of ["typecheck", "lint", "format:check", "test:equality", "test:property"]) {
      expect(checks).toMatch(new RegExp(`\\n {8}run: pnpm ${script}\\n`));
    }
    // SRV-CI-SHARD-PO-VREMENU: the unit and integration files of a leg come from
    // the time-based plan (was vitest --shard by file count); an empty plan fails
    // instead of running every file.
    for (const script of ["test:unit", "test:integration"]) {
      const project = script.slice("test:".length);
      expect(checks).toContain(
        `${CHECKS_SHARD_ENV}        run: |\n` +
          `          mapfile -t FILES < <(node .github/workflows/shard-plan.ts ${project} "$SHARD")\n` +
          `          [ "\${#FILES[@]}" -gt 0 ]\n` +
          `          pnpm ${script} "\${FILES[@]}"\n`,
      );
    }
    // The property tests run twice per run (two fast-check seeds, as before on legs 3/4 and
    // 4/4), both times on their own leg.
    const propertyRuns = [...checks.matchAll(/\n {8}run: pnpm test:property\n/g)].map((m) =>
      checks.slice(checks.lastIndexOf("\n      - ", m.index), m.index + 1),
    );
    expect(propertyRuns).toHaveLength(2);
    // No test leg also runs the property tests, so none is planned with a reserved load.
    expect(CI).not.toContain("--reserve");
    for (const step of propertyRuns) {
      expect(step).toContain(`\n        if: matrix.leg == '${PROPERTY_LEG}'\n`);
    }
    // Each static check runs on the static leg, the property tests on their own leg
    // (both runs checked above); the sharded tests on every test leg.
    // SRV-CI-UBRZANJE: the static leg runs in parallel with the test legs;
    // every check still runs once per run, as on leg 1 before (ZEL-CI-SRV).
    const onStatic = `matrix.leg == '${STATIC_LEG}'`;
    const legs: Record<string, string> = {
      "pnpm typecheck": onStatic,
      "node scripts/db/migrations-ledger.ts --base": onStatic,
      "node scripts/db/squawk-migrations.ts --squawk": onStatic,
      "pnpm lint": onStatic,
      "pnpm format:check": `${onStatic} || matrix.leg == '${DOCS_LEG}'`,
      "pnpm test:unit server/docs-links.test.ts": `matrix.leg == '${DOCS_LEG}'`,
      "pnpm test:property": `matrix.leg == '${PROPERTY_LEG}'`,
      "pnpm test:equality": onStatic,
      "pnpm release:check": onStatic,
      "pnpm contracts:breaking --merge-parent": `github.event_name == 'pull_request' && ${onStatic}`,
      "docker build -f infra/web/Dockerfile -t ductura-web:ci .": onStatic,
      "docker build -f infra/web/Dockerfile --target test-server": onStatic,
      'pnpm test:unit "${FILES': `matrix.leg != '${STATIC_LEG}' && matrix.leg != '${PROPERTY_LEG}' && matrix.leg != '${DOCS_LEG}'`,
      'pnpm test:integration "${FILES': `matrix.leg != '${STATIC_LEG}' && matrix.leg != '${PROPERTY_LEG}' && matrix.leg != '${DOCS_LEG}'`,
    };
    for (const [command, leg] of Object.entries(legs)) {
      const at = checks.indexOf(command);
      const step = checks.slice(checks.lastIndexOf("\n      - ", at), at);
      expect(at, command).toBeGreaterThan(0);
      expect(step, command).toContain(`\n        if: ${leg}\n`);
    }
    // Every condition names a leg of the matrix: a step on a leg that does not exist would never run.
    const conditions = [...checks.matchAll(/matrix\.leg [!=]= '([^']+)'/g)];
    expect(conditions.length).toBeGreaterThan(0);
    for (const leg of conditions) {
      expect([...FULL_LEGS, DOCS_LEG], leg[0]).toContain(leg[1]);
    }
    expect(checks).not.toContain("matrix.shard");
  });

  // DOCS-CI-BRZO: which steps of checks run on which leg, from the conditions as
  // written. The docs leg runs the install, the format check and the document
  // links, nothing else; every full leg runs exactly what it ran before.
  it("the docs leg runs only the format check and the document links", () => {
    const checks = job("checks");
    const steps = checks
      .slice(checks.indexOf("\n    steps:\n"))
      .split(/\n(?= {6}- )/)
      .slice(1);
    const runs = (step: string, leg: string, event: string): boolean => {
      const condition = /(?:^ {6}- |\n {8})if: (.+)\n/.exec(step)?.[1];
      if (condition === undefined) return true;
      return condition.split(" || ").some((any) =>
        any.split(" && ").every((term) => {
          const match = /^(matrix\.leg|github\.event_name) ([!=]=) '([^']+)'$/.exec(term);
          expect(match, term).not.toBeNull();
          const [, name, op, value] = match!;
          const actual = name === "matrix.leg" ? leg : event;
          return op === "==" ? actual === value : actual !== value;
        }),
      );
    };
    const label = (step: string) =>
      (/name: (.+)/.exec(step) ?? /(?:run|uses): (.+)/.exec(step))![1];
    const on = (leg: string, event = "pull_request") =>
      steps.filter((step) => runs(step, leg, event)).map(label);
    const setup = on(DOCS_LEG).slice(0, 4);
    expect(setup.at(-1)).toBe("pnpm install --frozen-lockfile");
    expect(on(DOCS_LEG)).toEqual([...setup, "Formatiranje", "Poveznice dokumenata"]);
    for (const leg of FULL_LEGS) expect(on(leg), leg).not.toContain("Poveznice dokumenata");
    expect(on(STATIC_LEG).length).toBeGreaterThan(15);
    for (const leg of TEST_LEGS) {
      expect(on(leg), leg).toEqual([...setup, "Unit testovi", "Integracijski testovi"]);
    }
    expect(on(PROPERTY_LEG)).toEqual([
      ...setup,
      "Svojstveni testovi (1/2)",
      "Svojstveni testovi (2/2)",
    ]);
    // Every step runs on some full leg, so the docs profile drops no check of code.
    const full = new Set(FULL_LEGS.flatMap((leg) => on(leg)));
    for (const step of steps.map(label)) {
      if (step !== "Poveznice dokumenata") expect(full, step).toContain(step);
    }
  });

  // The matrix picks the docs leg only for the exact output docs: GitHub's
  // `a && b || c` gives c for any other output, empty or unknown included. The
  // draft leg (CI-NACRT-BRZO) needs a true draft state; a push has none (null).
  it("only the docs profile gives the docs leg, only a draft the quick leg", () => {
    const expression = /\n {8}leg: \$\{\{ fromJSON\((.+)\) \}\}\n/.exec(job("checks"))?.[1];
    expect(expression).toBeDefined();
    const [, docsArray, testedArray, draftArray, fullArray] =
      /^needs\.scope\.outputs\.profile == 'docs' && '(\[[^']*\])' \|\| needs\.scope\.outputs\.profile == 'tested' && '(\[[^']*\])' \|\| github\.event\.pull_request\.draft && '(\[[^']*\])' \|\| '(\[[^']*\])'$/.exec(
        expression!,
      ) ?? [];
    expect(JSON.parse(docsArray!)).toEqual([DOCS_LEG]);
    expect(JSON.parse(testedArray!)).toEqual(TESTED_LEGS);
    expect(JSON.parse(draftArray!)).toEqual(DRAFT_LEGS);
    expect(JSON.parse(fullArray!)).toEqual(FULL_LEGS);
    const legs = (profile: string, draft: boolean | null = false) =>
      JSON.parse(
        (profile === "docs" && docsArray) ||
          (profile === "tested" && testedArray) ||
          (draft && draftArray) ||
          fullArray!,
      ) as string[];
    for (const profile of ["full", "", "Docs", "docs ", "Tested", "unknown"]) {
      expect(legs(profile), profile).toEqual(FULL_LEGS);
      expect(legs(profile, null), profile).toEqual(FULL_LEGS);
      expect(legs(profile, true), profile).toEqual(DRAFT_LEGS);
    }
    expect(legs("docs")).toEqual([DOCS_LEG]);
    expect(legs("tested", null)).toEqual(TESTED_LEGS);
    expect(legs("docs", true)).toEqual([DOCS_LEG]);
  });

  // Both test jobs run as legs (checks four test legs and a static one, database three). Each leg runs its
  // share of the files of the unit, integration, database and integration-pg
  // projects, and in database its share of the main pgTAP files (ZEL-CI-SRV,
  // scripts/db/native-db.ts); database runs every other step (migrations, the
  // other pgTAP, VS-1) on every leg, checks each other step on one or two
  // legs. ci-ok sees one result per job, failed when any leg failed.
  it("splits the vitest projects across the legs of checks and database, nothing else", () => {
    for (const [name, matrixText, legName] of [
      ["checks", CHECKS_MATRIX, CHECKS_LEG_NAME],
      ["database", MATRIX(LEGS["database"]!), LEG_NAME],
    ] as const) {
      const body = job(name);
      const matrix = body.indexOf(matrixText);
      expect(body.split("\n")[2], name).toMatch(legName);
      expect(matrix, name).toBeGreaterThan(body.indexOf("\n    strategy:\n"));
      expect(matrix, name).toBeLessThan(body.indexOf("\n    steps:\n"));
      // Both jobs plan their files by time (shard-plan.ts, SRV-CI-SHARD-PO-VREMENU for
      // checks, CI-BRZ-SRV-SHARD for database), so no job uses vitest --shard.
      expect(body, name).not.toContain("--shard");
    }
    expect([...CI.matchAll(/strategy:/g)]).toHaveLength(2);
    expect(CI).not.toContain("--shard");
    expect([...job("checks").matchAll(/SHARD: /g)]).toHaveLength(2);
    const database = job("database");
    const tests = database.search(DATABASE_TESTS);
    expect(database.slice(database.indexOf("- name: Testovi migracija"), tests)).toContain(
      SHARD_ENV,
    );
    // The main pgTAP gets the leg too; native-db.ts splits its files by SHARD.
    const pgtap = database.indexOf('run: PATH="$PGBIN:$PATH" pnpm test:db:native\n');
    expect(database.slice(database.indexOf("- name: pgTAP glavne baze"), pgtap)).toContain(
      `\n        env:${SHARD_ENV}        `,
    );
    expect([...database.matchAll(/SHARD: /g)]).toHaveLength(2);
    // The two runs are exactly what `pnpm test:database` runs locally.
    const scripts = (
      JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    expect(scripts["test:database"]).toBe(
      "vitest run --project database && pnpm test:integration:pg",
    );
    expect(scripts["test:integration:pg"]).toBe("vitest run --project integration-pg");
  });

  it("installs PostgreSQL with the production major version and runs pgTAP", () => {
    const database = job("database");
    const majors = [...database.matchAll(/postgresql[-/](\d+)/g)].map((match) => Number(match[1]));
    expect(majors.length).toBeGreaterThanOrEqual(3);
    for (const major of majors) expect(major).toBe(POSTGRES_MAJOR);
    expect(database).toContain(`postgresql-${POSTGRES_MAJOR}-pgtap`);
    expect(database).toContain(`PGBIN: /usr/lib/postgresql/${POSTGRES_MAJOR}/bin`);
    expect(database).toMatch(/grep -qx "fpr:::::::::\$PGDG_KEY_FINGERPRINT:"/);
    expect(database).toContain('pg_prove --psql-bin "$PGBIN/psql"');
    expect(database).toContain("No pgTAP test files found.");
    expect(database).not.toMatch(/docker|services:|container:/i);
  });

  it("the pgTAP smoke test expects the same major version", () => {
    expect(SMOKE).toContain(
      `/ 10000, ${POSTGRES_MAJOR}, 'PostgreSQL major version matches production'`,
    );
    expect(SMOKE).toMatch(/SELECT plan\(2\);/);
  });
});

// CI-RED-SBOM: the SBOM and the production build without source maps run in
// the static leg of checks, not in a workflow of their own (one runner less on
// every pull request push).
describe("SBOM in the static leg", () => {
  it("has no separate SBOM workflow", () => {
    expect(existsSync(resolve(ROOT, ".github/workflows/sbom.yml"))).toBe(false);
  });

  it("builds the SBOM from the locked production dependencies and keeps it", () => {
    const checks = job("checks");
    const sbom = checks.indexOf("      - name: SBOM iz zaključanih produkcijskih ovisnosti\n");
    expect(sbom).toBeGreaterThan(checks.indexOf("      - run: pnpm install --frozen-lockfile\n"));
    const steps = checks.slice(sbom);
    expect(steps).toContain(
      "npm exec --yes --package=pnpm@11.28.13 -- pnpm --pm-on-fail=ignore sbom",
    );
    expect(steps).toContain("--sbom-format cyclonedx --sbom-type application");
    expect(steps).toContain("--prod --lockfile-only --out sbom-out/sbom.cdx.json");
    expect(steps).toMatch(
      /name: institution-server-sbom\n {10}path: sbom-out\/sbom\.cdx\.json\n {10}if-no-files-found: error\n/,
    );
  });

  it("fails when the production build accepts a source map", () => {
    const checks = job("checks");
    const build = checks.slice(
      checks.indexOf("      - name: Produkcijski build bez source mapa\n"),
    );
    expect(build).toMatch(
      /^ {6}- name: Produkcijski build bez source mapa\n {8}if: matrix\.leg == 'provjere'\n/,
    );
    expect(build).toContain('touch "$probe"');
    expect(build).toMatch(
      /if pnpm build > "\$RUNNER_TEMP\/build-with-map\.log" 2>&1; then\n.*\n {12}exit 1\n/,
    );
    expect(build).toContain(
      "grep -F 'Production build contains source maps: source-map-check/probe.js.map'",
    );
  });

  it("runs every SBOM step only in the static leg", () => {
    const checks = job("checks");
    const tail = checks.slice(
      checks.indexOf("      - name: SBOM iz zaključanih produkcijskih ovisnosti\n"),
    );
    const steps = tail.split(/\n(?= {6}- )/);
    expect(steps).toHaveLength(3);
    for (const step of steps) expect(step).toContain("if: matrix.leg == 'provjere'");
  });
});

// ZEL-SRV-CI-GHCR-OBJAVA (CI 429 step B0): base-images.yml copies the pinned base
// images to GHCR. Only a manual run on main, packages: write only in its one job,
// actions pinned by SHA, no secret but the run token, and the digests it copies
// are the ones infra/web/Dockerfile and compose.yaml pin.
type Doc = Record<string, unknown>;
const BASE_IMAGES = readFileSync(resolve(ROOT, ".github/workflows/base-images.yml"), "utf8");
// GitHub applies no `<<` merge key; a duplicate key is an error.
const readYaml = (text: string): Doc => parse(text, { uniqueKeys: true, merge: false }) as Doc;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

/** tag@digest of every FROM in a Dockerfile, or of the postgres base in compose.yaml. */
function pinned(file: string, pattern: RegExp): string[] {
  const text = readFileSync(resolve(ROOT, file), "utf8");
  return [...text.matchAll(pattern)].map((match) => `${match[1]!}@${match[2]!}`);
}
const PINNED_NODE = [
  // ZEL-SRV-CI-WEB-GHCR: the web image names the GHCR copy itself.
  ...pinned(
    "infra/web/Dockerfile",
    /^FROM \S+\/(?:ci-base-)?node:([\w.-]+)@(sha256:[0-9a-f]{64})\b/gm,
  ),
  // ZEL-SRV-CI-FAKEOIDC-GHCR: the provider's image names the GHCR copy itself.
  ...pinned(
    "infra/fake-oidc/Dockerfile",
    /^FROM \S+\/(?:ci-base-)?node:([\w.-]+)@(sha256:[0-9a-f]{64})\b/gm,
  ),
];
const PINNED_POSTGRES = pinned(
  "compose.yaml",
  /POSTGRES_BASE_IMAGE: \$\{DUCTUS_POSTGRES_IMAGE:-\S+postgres:([\w.-]+)@(sha256:[0-9a-f]{64})\}/g,
);

function baseImagesViolations(doc: Doc): string[] {
  const out: string[] = [];
  const on = doc["on"];
  if (on === null || typeof on !== "object" || Array.isArray(on)) out.push("on: not a mapping");
  else {
    const triggers = Object.keys(on);
    if (triggers.join() !== "workflow_dispatch") out.push(`on: ${triggers.join()}`);
    if ((on as Doc)["workflow_dispatch"] != null) out.push("on: workflow_dispatch has inputs");
  }
  if (JSON.stringify(doc["permissions"]) !== "{}") out.push("permissions: not {}");
  const jobs = (doc["jobs"] ?? {}) as Record<string, Doc>;
  if (Object.keys(jobs).join() !== "copy") out.push(`jobs: ${Object.keys(jobs).join()}`);
  const copy = jobs["copy"] ?? {};
  if (JSON.stringify(copy["permissions"]) !== '{"contents":"read","packages":"write"}')
    out.push(`copy.permissions: ${JSON.stringify(copy["permissions"])}`);
  if (copy["if"] !== "github.ref == 'refs/heads/main'") out.push(`copy.if: ${String(copy["if"])}`);
  const text = stringify(doc);
  for (const match of text.matchAll(/\buses: *(\S+)/g))
    if (!/@[0-9a-f]{40}$/.test(match[1]!)) out.push(`uses: ${match[1]!}`);
  for (const match of text.matchAll(/\$\{\{\s*(secrets\.\w+|github\.token)\s*\}\}/g))
    if (match[1] !== "github.token") out.push(`secret: ${match[1]!}`);
  const matrix = ((copy["strategy"] as Doc | undefined)?.["matrix"] ?? {}) as Doc;
  const images = (matrix["image"] ?? []) as Doc[];
  const want = [
    ["node", PINNED_NODE],
    ["postgres", PINNED_POSTGRES],
  ] as const;
  if (images.map((image) => image["name"]).join() !== "node,postgres")
    out.push("matrix: not node, postgres");
  for (const [name, refs] of want) {
    const image = images.find((entry) => entry["name"] === name) ?? {};
    if (image["source"] !== `docker.io/library/${name}`) out.push(`${name}: source`);
    if (image["target"] !== `ghcr.io/ductura/ci-base-${name}`) out.push(`${name}: target`);
    if (!DIGEST.test(String(image["digest"]))) out.push(`${name}: digest`);
    const ref = `${String(image["tag"])}@${String(image["digest"])}`;
    if (refs.length === 0 || refs.some((pin) => pin !== ref))
      out.push(`${name}: not ${refs.join()}`);
  }
  const runs = ((copy["steps"] ?? []) as Doc[]).map((step) => String(step["run"] ?? ""));
  const copies = runs.flatMap((run) => run.match(/^ *skopeo copy .*$/gm) ?? []);
  if (
    copies.length !== 1 ||
    !copies[0]!.includes("skopeo copy --all --preserve-digests ") ||
    !copies[0]!.includes(" --src-no-creds ") ||
    !copies[0]!.endsWith('"docker://$SOURCE@$DIGEST" "docker://$TARGET:$TAG"')
  )
    out.push(`copy: ${copies.join(" | ")}`);
  // Only a confirmed "does not exist" may reach the copy; any other inspect error stops it.
  const guard = runs.find((run) => /^ *skopeo copy /m.test(run)) ?? "";
  const copyAt = guard.search(/^ *skopeo copy /m);
  const notFoundAt = guard.indexOf(
    "grep -Eiq 'manifest unknown|name unknown' \"$dir/existing.err\" || {",
  );
  if (notFoundAt < 0 || notFoundAt > copyAt || !guard.slice(notFoundAt, copyAt).includes("exit 1"))
    out.push("copy: not only after a confirmed missing tag");
  // A tag that already holds another index fails before the copy; it is never moved.
  const keepAt = guard.indexOf(
    '[ "$got" = "$DIGEST" ] || { echo "::error::$TARGET:$TAG already is $got, not $DIGEST; not moved"; exit 1; }',
  );
  if (keepAt < 0 || keepAt > copyAt) out.push("copy: may move a tag that holds another index");
  const check = runs.find((run) => run.includes('for ref in "$TARGET:$TAG" "$TARGET@$DIGEST"'));
  if (
    check === undefined ||
    !check.includes('[ "$got" = "$DIGEST" ] || {') ||
    !check.includes("exit 1") ||
    !check.includes('[ "$got" = "$child" ] || {')
  )
    out.push("no digest check in GHCR");
  return out;
}

describe("base-images.yml", () => {
  const mutate = (change: (doc: Doc) => void): Doc => {
    const doc = readYaml(BASE_IMAGES);
    change(doc);
    return doc;
  };
  const copyJob = (doc: Doc): Doc => (doc["jobs"] as Record<string, Doc>)["copy"]!;
  const image = (doc: Doc, i: number): Doc =>
    ((copyJob(doc)["strategy"] as Doc)["matrix"] as { image: Doc[] }).image[i]!;
  const steps = (doc: Doc): Doc[] => copyJob(doc)["steps"] as Doc[];

  it("pins the same node and postgres digests as the images and compose", () => {
    expect(PINNED_NODE.length).toBeGreaterThanOrEqual(5);
    expect(new Set(PINNED_NODE).size).toBe(1);
    expect(PINNED_POSTGRES.length).toBe(2);
    expect(new Set(PINNED_POSTGRES).size).toBe(1);
  });

  it("passes the check as it is", () => {
    expect(baseImagesViolations(readYaml(BASE_IMAGES))).toEqual([]);
  });

  it.each<[string, (doc: Doc) => void]>([
    ["a pull_request trigger", (doc) => ((doc["on"] as Doc)["pull_request"] = null)],
    ["a pull_request_target trigger", (doc) => ((doc["on"] as Doc)["pull_request_target"] = null)],
    ["a push trigger", (doc) => ((doc["on"] as Doc)["push"] = { branches: ["main"] })],
    ["a dispatch input", (doc) => ((doc["on"] as Doc)["workflow_dispatch"] = { inputs: {} })],
    ["packages: write for the workflow", (doc) => (doc["permissions"] = { packages: "write" })],
    [
      "contents: write in the job",
      (doc) => ((copyJob(doc)["permissions"] as Doc)["contents"] = "write"),
    ],
    ["id-token in the job", (doc) => ((copyJob(doc)["permissions"] as Doc)["id-token"] = "write")],
    ["no branch guard", (doc) => delete copyJob(doc)["if"]],
    ["another branch", (doc) => (copyJob(doc)["if"] = "github.ref != ''")],
    ["a second job", (doc) => ((doc["jobs"] as Doc)["more"] = { "runs-on": "ubuntu-24.04" })],
    ["an action by tag", (doc) => steps(doc).unshift({ uses: "actions/checkout@v7" })],
    ["another secret", (doc) => (steps(doc)[1]!["env"] = { token: "${{ secrets.GHCR_TOKEN }}" })],
    ["another node digest", (doc) => (image(doc, 0)["digest"] = `sha256:${"0".repeat(64)}`)],
    ["another postgres tag", (doc) => (image(doc, 1)["tag"] = "17.10-trixie")],
    ["another registry", (doc) => (image(doc, 0)["target"] = "docker.io/ductura/ci-base-node")],
    ["a source by tag", (doc) => (image(doc, 1)["source"] = "mirror.gcr.io/library/postgres")],
    [
      "a copy that does not keep digests",
      (doc) => {
        const step = steps(doc).find((s) => String(s["run"]).includes("skopeo copy"))!;
        step["run"] = String(step["run"]).replace(" --preserve-digests", "");
      },
    ],
    [
      "a copy of one platform",
      (doc) => {
        const step = steps(doc).find((s) => String(s["run"]).includes("skopeo copy"))!;
        step["run"] = String(step["run"]).replace("copy --all ", "copy ");
      },
    ],
    [
      "a copy after any inspect error",
      (doc) => {
        const step = steps(doc).find((s) => String(s["run"]).includes("skopeo copy"))!;
        step["run"] = String(step["run"]).replace(/^ *grep -Eiq .*\n/m, "");
      },
    ],
    [
      "a tag with another index moved",
      (doc) => {
        const step = steps(doc).find((s) => String(s["run"]).includes("skopeo copy"))!;
        step["run"] = String(step["run"]).replace(
          /^ *\[ "\$got" = "\$DIGEST" \] \|\| .*not moved.*\n/m,
          "",
        );
      },
    ],
    [
      "a source read with credentials",
      (doc) => {
        const step = steps(doc).find((s) => String(s["run"]).includes("skopeo copy"))!;
        step["run"] = String(step["run"]).replace(" --src-no-creds", "");
      },
    ],
    [
      "no digest check",
      (doc) => {
        const step = steps(doc).find((s) => String(s["name"]) === "Provjera digesta u GHCR")!;
        step["run"] = "true";
      },
    ],
  ])("fails with %s", (_name, change) => {
    expect(baseImagesViolations(mutate(change))).not.toEqual([]);
  });
});
