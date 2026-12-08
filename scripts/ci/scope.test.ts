import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  ciProfile,
  classifyDiff,
  DOCS_ONLY_PATHS,
  isDatabaseFreeTest,
  isOrdinaryDoc,
  jobsFor,
} from "./index.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const ZERO = "0".repeat(40);
const SHA = "a".repeat(40);

/** One `git diff --raw -z --abbrev=40` record. */
function record(path: string, status = "M", before = "100644", after = "100644"): string {
  const modes =
    status === "A" ? ["000000", after] : status === "D" ? [before, "000000"] : [before, after];
  const left = status === "A" ? ZERO : SHA;
  const right = status === "D" ? ZERO : SHA;
  return `:${modes[0]} ${modes[1]} ${left} ${right} ${status}\0${path}\0`;
}

// DOCS-CI-BRZO: two documents on the list, used as examples throughout.
const DOC = "docs/plan/kartice/SRV-8D.md";
const OTHER = "docs/nalazi/M1.7.md";

describe("classifyDiff: path to jobs", () => {
  // A1: a listed document added, modified or deleted alone, or all of them at once.
  it.each([...DOCS_ONLY_PATHS].flatMap((path) => ["A", "M", "D"].map((status) => [path, status])))(
    "%s (%s) alone needs no database job",
    (path, status) => {
      expect(classifyDiff(record(path, status))).toBe("docs");
      expect(jobsFor("docs")).toEqual(["checks"]);
    },
  );

  it("every listed document changed together is still docs", () => {
    expect(classifyDiff([...DOCS_ONLY_PATHS].map((path) => record(path)).join(""))).toBe("docs");
    expect(classifyDiff(record(DOC, "A") + record(OTHER, "D"))).toBe("docs");
  });

  it.each([
    ["server/server.ts"],
    ["db/tests/00-environment.sql"],
    ["db/tests/README.md.sql"],
    ["package.json"],
    ["pnpm-lock.yaml"],
    [".github/workflows/ci.yml"],
    [".github/pull_request_template.md"],
    ["scripts/ci/scope.ts"],
    ["scripts/ci/docs-allowlist.ts"],
    ["vitest.config.ts"],
    [".prettierignore"],
    ["docs/diagram.svg"],
    ["docs"],
    ["CLAUDE.md"],
    ["AGENTS.md"],
    [".claude/rules/baza.md"],
  ])("%s needs the full profile", (path) => {
    expect(classifyDiff(record(path))).toBe("full");
    expect(jobsFor("full")).toEqual(["checks", "database"]);
  });

  // A9: documents a test, a tool or the build reads, and every README, are never docs.
  it.each([
    ["README.md"],
    ["server/contracts/README.md"],
    ["scripts/ci/README.md"],
    ["docs/server-map.md"],
    ["docs/CODE_STYLE.md"],
    ["docs/account-permissions.md"],
    ["docs/OPERATIONS.md"],
    ["docs/DEPLOY.md"],
    ["docs/STAGING.md"],
    ["docs/vs1-rute.md"],
    ["docs/plan/PRODUKCIJA-INFRA.md"],
    ["docs/plan/PLAN-MIGRACIJE.md"],
    ["docs/privacy/08-inventar-tokova-podataka.md"],
    ["docs/backend/server-route-inventory.md"],
    ["docs/contracts/document-schema-v4.md"],
  ])("%s, read outside docs/, needs the full profile", (path) => {
    expect(DOCS_ONLY_PATHS.has(path)).toBe(false);
    expect(classifyDiff(record(path))).toBe("full");
  });

  // A10: a new document that is not on the list, even next to listed ones.
  it.each([
    ["docs/plan/kartice/SRV-99Z.md"],
    ["docs/nova.md"],
    ["docs/nalazi/nacionalni-opseg/x.md"],
  ])("a new unlisted document %s needs the full profile", (path) => {
    expect(classifyDiff(record(path, "A"))).toBe("full");
    expect(classifyDiff(record(DOC) + record(path, "A"))).toBe("full");
  });

  // A2, A3, A5: one other file among listed documents.
  it("one code, workflow or unlisted file among listed documents needs the full profile", () => {
    expect(classifyDiff(record(DOC) + record("server/server.ts"))).toBe("full");
    expect(classifyDiff(record("server/server.ts") + record(DOC))).toBe("full");
    expect(classifyDiff(record(DOC) + record(".github/workflows/ci.yml"))).toBe("full");
    expect(classifyDiff(record(DOC, "D") + record("docs/STAGING.md"))).toBe("full");
    expect(classifyDiff(record(DOC, "D") + record("server/server.ts", "D"))).toBe("full");
  });

  // A4: with --no-renames a rename is a deletion and an addition; either side outside the list is full.
  it("a rename into or out of code needs the full profile", () => {
    expect(classifyDiff(record(DOC, "D") + record("server/SRV-8D.md", "A"))).toBe("full");
    expect(classifyDiff(record("server/x.ts", "D") + record(DOC, "A"))).toBe("full");
    expect(classifyDiff(record(DOC, "D") + record("docs/plan/kartice/srv-8d.md", "A"))).toBe(
      "full",
    );
    expect(classifyDiff(record(DOC, "R100"))).toBe("full");
  });
});

describe("classifyDiff: anything unusual is never docs", () => {
  // A6.
  it("an empty diff is full", () => {
    expect(classifyDiff("")).toBe("full");
  });

  // A11: only a regular file added, modified or deleted; the path here is a listed document.
  it.each([
    ["executable", record(DOC, "M", "100644", "100755")],
    ["symlink", record(DOC, "M", "120000", "120000")],
    ["submodule", record(DOC, "A", "000000", "160000")],
    ["type change", record(DOC, "T", "120000", "100644")],
    ["copy", record(DOC, "C100")],
    ["rename", record(DOC, "R100")],
    ["unknown status", record(DOC, "X")],
    ["unmerged", record(DOC, "U")],
    ["added with an old mode", `:100644 100644 ${ZERO} ${SHA} A\0${DOC}\0`],
  ])("%s is full", (label, raw) => {
    expect(classifyDiff(raw)).toBe("full");
  });

  it.each([
    ["missing trailing NUL", record("docs/a.md").slice(0, -1)],
    ["header without path", `:100644 100644 ${SHA} ${SHA} M\0`],
    ["empty path", `:100644 100644 ${SHA} ${SHA} M\0\0`],
    ["short sha", `:100644 100644 abc ${SHA} M\0docs/a.md\0`],
    ["uppercase sha", `:100644 100644 ${"A".repeat(40)} ${SHA} M\0docs/a.md\0`],
    ["text instead of a record", "docs/a.md\0README.md\0"],
    ["CRLF header", `:100644 100644 ${SHA} ${SHA} M\r\0docs/a.md\0`],
  ])("%s throws", (label, raw) => {
    expect(() => classifyDiff(raw)).toThrow();
  });
});

describe("isOrdinaryDoc: path classes", () => {
  it.each([
    ["Docs/a.md"],
    ["docs/a.MD"],
    ["docs/a.Md"],
    ["readme.md"],
    ["README.MD"],
    ["docs\\a.md"],
    ["docs/sub\\README.md"],
    ["C:\\docs\\a.md"],
    ["/docs/a.md"],
    ["./docs/a.md"],
    ["docs/./a.md"],
    ["docs/../server/a.md"],
    ["docs//a.md"],
    ["docs/"],
    ["docs/.md"],
    ["docs/a.md/"],
    ["docs/a\r\n.md"],
    ["docs/a\t.md"],
    ["docs/a\u00a0.md"],
    ["docs/a\u007f.md"],
    ["docs/a\u0085.md"],
    ["docs/a\u0000.md"],
    ["docs/a\u2028.md"],
    ["docs/a\ufeff.md"],
    ["docs/a.md "],
    [" README.md"],
    ["README.md\n"],
    ["toString"],
    ["__proto__"],
    ["constructor"],
    ["db/README.md/x.sql"],
    // Variants of a listed document.
    ["Docs/plan/kartice/SRV-8D.md"],
    ["docs/plan/kartice/srv-8d.md"],
    ["docs/plan/kartice/SRV-8D.MD"],
    ["docs\\plan\\kartice\\SRV-8D.md"],
    ["./docs/plan/kartice/SRV-8D.md"],
    ["/docs/plan/kartice/SRV-8D.md"],
    ["docs/plan/kartice/../kartice/SRV-8D.md"],
    ["docs/plan//kartice/SRV-8D.md"],
    ["docs/plan/kartice/SRV-8D.md "],
    ["docs/plan/kartice/SRV-8D.md\n"],
    ["docs/plan/kartice/SRV-8D.md/"],
    ["docs/plan/kartice"],
    ["docs/plan/kartice/SRV-8D"],
    ["docs/plan/kartice/SRV-8D.md.bak"],
    // Ordinary under the old pattern, not on the list.
    ["docs/a.md"],
    ["README.md"],
    ["docs/__proto__.md"],
    ["docs/toString.md"],
    ["constructor/README.md"],
  ])("%j is not an ordinary document", (path) => {
    expect(isOrdinaryDoc(path)).toBe(false);
  });

  it("every listed document is ordinary", () => {
    expect(DOCS_ONLY_PATHS.size).toBeGreaterThan(0);
    for (const path of DOCS_ONLY_PATHS) expect(isOrdinaryDoc(path), path).toBe(true);
  });

  it("non-strings are not documents", () => {
    for (const value of [undefined, null, 1, {}, [DOC], new String(DOC)]) {
      expect(isOrdinaryDoc(value)).toBe(false);
    }
  });
});

describe("ciProfile on real commits", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-scope-"));
  const git = (...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=CI", "-c", "user.email=ci@primjer.invalid", ...args], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
  const commit = (path: string, text: string): string => {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
    git("add", path);
    git("commit", "-q", "-m", path);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  const base = commit(DOC, "a\n");
  const docs = commit(DOC, "b\n");
  const code = commit("server/server.ts", "c\n");
  const unlisted = commit("docs/plan/kartice/SRV-99Z.md", "d\n");
  git("mv", DOC, "server/SRV-8D.md");
  git("commit", "-q", "-m", "mv");
  const moved = git("rev-parse", "HEAD");
  git("rm", "-q", "server/SRV-8D.md");
  git("commit", "-q", "-m", "rm");
  const gone = git("rev-parse", "HEAD");
  const restored = commit(DOC, "e\n");
  const readme = commit("README.md", "f\n");
  const pr = (baseSha: string, headSha: string, baseRef = "main") =>
    ciProfile({ eventName: "pull_request", baseRef, baseSha, headSha, cwd: dir });

  it("a documents-only pull request into main is docs", () => {
    expect(pr(base, docs)).toBe("docs");
  });

  it("a documents-only pull request into the migration base is docs", () => {
    expect(pr(base, docs, "migracija/kopija-ductus-backend")).toBe("docs");
    expect(pr(base, code, "migracija/kopija-ductus-backend")).toBe("full");
  });

  it("a pull request with code is full", () => {
    expect(pr(base, code)).toBe("full");
    expect(pr(docs, code)).toBe("full");
  });

  it("an unlisted document, a rename out of the list or a README is full; a listed one is docs", () => {
    expect(pr(code, unlisted)).toBe("full");
    expect(pr(unlisted, moved)).toBe("full");
    expect(pr(moved, gone)).toBe("full");
    expect(pr(restored, readme)).toBe("full");
    // Adding a listed document back is docs again.
    expect(pr(gone, restored)).toBe("docs");
  });

  it("an identical head is full, never docs", () => {
    expect(pr(docs, docs)).toBe("full");
  });

  it("push, schedule and stacked pull requests are full without reading git", () => {
    // A7, A8 (no Mergify here): every event but pull_request is full.
    for (const eventName of [
      "push",
      "schedule",
      "workflow_dispatch",
      "merge_group",
      "pull_request_target",
      "workflow_call",
      "repository_dispatch",
      "Pull_request",
      "",
      undefined,
    ]) {
      expect(ciProfile({ eventName, baseRef: "main", baseSha: base, headSha: docs })).toBe("full");
    }
    expect(pr(base, docs, "feature")).toBe("full");
    expect(pr(base, docs, "Main")).toBe("full");
    expect(pr(base, docs, "migracija/kopija-ductus-front")).toBe("full");
    expect(pr(base, docs, "migracija/kopija-ductus-backend/x")).toBe("full");
    for (const eventName of ["push", "schedule"]) {
      expect(
        ciProfile({
          eventName,
          baseRef: "migracija/kopija-ductus-backend",
          baseSha: base,
          headSha: docs,
        }),
      ).toBe("full");
    }
  });

  it.each([
    ["short", "abc123"],
    ["branch name", "main"],
    ["option", "--output=/tmp/x"],
    ["uppercase", "A".repeat(40)],
    ["empty", ""],
  ])("a %s head SHA throws", (label, headSha) => {
    expect(() => pr(base, headSha)).toThrow("CI scope needs full commit SHAs");
  });

  it("an unknown commit throws instead of passing as docs", () => {
    expect(() => pr(base, "b".repeat(40))).toThrow();
  });
});

// CI-BRZ-SRV-DB-OPSEG: nodb, every leg of checks without the database job.
const UNIT = "server/http/assignment-copy/copy.test.ts";
const PGLITE = "server/http/rate-limit.integration.test.ts";

describe("isDatabaseFreeTest: test files the database job never loads", () => {
  it.each([
    [UNIT],
    [PGLITE],
    ["server/domain/x.property.test.ts"],
    ["tests/lint/dynamic-load.test.ts"],
    ["tests/contracts/contract-only.test.ts"],
    ["packages/contracts/x.test.ts"],
    ["locales/hr.test.ts"],
    ["scripts/forbidden-terms/scan.test.ts"],
    ["server/x.PG.integration.test.tsx.test.ts"],
  ])("%s is database-free", (path) => {
    expect(isDatabaseFreeTest(path)).toBe(true);
  });

  it.each([
    // The database job's own tests and the areas it reads.
    ["server/http/notifications-archive.pg.integration.test.ts"],
    ["server/http/x.PG.Integration.Test.ts"],
    ["tests/sistem/x.pg.integration.test.ts"],
    ["tests/db/database-access.test.ts"],
    ["tests/db/aai-login.integration.test.ts"],
    ["Tests/DB/x.test.ts"],
    ["db/main/tests/x.test.ts"],
    ["server/database/with-actor.test.ts"],
    ["test-support/database/create-test-database.test.ts"],
    ["scripts/ci/scope.test.ts"],
    ["scripts/db/x.test.ts"],
    ["scripts/stack/x.test.ts"],
    ["scripts/operations/migration-drill/x.test.ts"],
    ["packages/test-fakes/oidc/x.test.ts"],
    [".github/workflows/x.test.ts"],
    // Not a test file.
    ["server/server.ts"],
    ["server/http/x.test.tsx"],
    ["server/http/x.test.ts.snap"],
    ["server/http/__snapshots__/x.test.ts.snap"],
    ["server/http/x.test.js"],
    ["server/http/x.spec.ts"],
    ["server/http/test.ts"],
    ["vitest.config.ts"],
    ["package.json"],
    // Path variants.
    [".test.ts"],
    ["server/.test.ts"],
    ["./server/x.test.ts"],
    ["/server/x.test.ts"],
    ["server//x.test.ts"],
    ["server/../db/x.test.ts"],
    ["server/./x.test.ts"],
    ["server\\x.test.ts"],
    ["server/x.test.ts "],
    [" server/x.test.ts"],
    ["server/x .test.ts"],
    ["server/x.test.ts\n"],
    ["server/x\u0000.test.ts"],
    ["server/x\u00a0.test.ts"],
    ["server/x.test.ts/"],
    [""],
  ])("%j is not database-free", (path) => {
    expect(isDatabaseFreeTest(path)).toBe(false);
  });

  it("non-strings are not test files", () => {
    for (const value of [undefined, null, 1, {}, [UNIT], new String(UNIT)]) {
      expect(isDatabaseFreeTest(value)).toBe(false);
    }
  });

  it("vitest still finds the database job's tests only where scope looks", () => {
    const config = readFileSync(resolve(ROOT, "vitest.config.ts"), "utf8");
    expect(config).toContain('const DATABASE = "tests/db/**/*.integration.test.ts";');
    expect(config).toContain("const PG = `${DIRS}/**/*.pg.integration.test.ts`;");
  });

  // What makes another test file unreachable: no tracked file imports one.
  // preProcessFile reads real import/export/require/import() specifiers, not
  // the text inside string literals (the lint fixtures in tests/lint).
  it("no tracked file imports a test file", () => {
    const files = execFileSync(
      "git",
      ["ls-files", "-z", "--", "*.ts", "*.mts", "*.cts", "*.js", "*.mjs", "*.cjs", "*.tsx"],
      {
        cwd: ROOT,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    )
      .split("\0")
      .filter(Boolean);
    expect(files.length).toBeGreaterThan(1000);
    const offenders: string[] = [];
    for (const file of files) {
      const { importedFiles } = ts.preProcessFile(
        readFileSync(resolve(ROOT, file), "utf8"),
        true,
        true,
      );
      for (const { fileName } of importedFiles) {
        if (/\.test(?:\.[cm]?[jt]sx?)?$/i.test(fileName)) offenders.push(`${file} -> ${fileName}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the guard sees a real import of a test file, not one in a string", () => {
    const names = (code: string) =>
      ts.preProcessFile(code, true, true).importedFiles.map((f) => f.fileName);
    expect(names('import { x } from "./y.test.ts";')).toEqual(["./y.test.ts"]);
    expect(names('export * from "./y.test";')).toEqual(["./y.test"]);
    expect(names('await import("./y.test.ts");')).toEqual(["./y.test.ts"]);
    expect(names("const s = 'import { x } from \"./y.test.ts\";';")).toEqual([]);
  });
});

describe("classifyDiff: nodb", () => {
  it("test files alone, or with listed documents, are nodb", () => {
    expect(classifyDiff(record(UNIT))).toBe("nodb");
    expect(classifyDiff(record(UNIT, "A") + record(PGLITE, "D"))).toBe("nodb");
    expect(classifyDiff(record(DOC) + record(UNIT))).toBe("nodb");
    expect(classifyDiff(record(UNIT) + record(DOC))).toBe("nodb");
    expect(jobsFor("nodb")).toEqual(["checks"]);
  });

  it("listed documents alone stay docs", () => {
    expect(classifyDiff(record(DOC) + record(OTHER))).toBe("docs");
  });

  it.each([
    ["server/http/assignment-copy/copy.ts"],
    ["server/http/notifications-archive.pg.integration.test.ts"],
    ["tests/db/database-access.test.ts"],
    ["db/main/migrations/20261219999999_x.sql"],
    ["server/database/with-actor.test.ts"],
    ["test-support/database/postgres.ts"],
    ["package.json"],
    ["pnpm-lock.yaml"],
    [".github/workflows/ci.yml"],
    ["scripts/ci/scope.test.ts"],
    ["docs/plan/kartice/SRV-99Z.md"],
    ["vitest.config.ts"],
  ])("a test file next to %s is full", (path) => {
    expect(classifyDiff(record(UNIT) + record(path))).toBe("full");
    expect(classifyDiff(record(path) + record(UNIT, "D"))).toBe("full");
  });

  it.each([
    ["executable", record(UNIT, "M", "100644", "100755")],
    ["symlink", record(UNIT, "A", "000000", "120000")],
    ["submodule", record(UNIT, "A", "000000", "160000")],
    ["copy", record(UNIT, "C100")],
    ["rename", record(UNIT, "R100")],
    ["unmerged", record(UNIT, "U")],
  ])("a test file as %s is full", (label, raw) => {
    expect(classifyDiff(raw)).toBe("full");
  });
});

describe("ciProfile: nodb only for a pull request into main that is not a train", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-scope-nodb-"));
  const git = (...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=CI", "-c", "user.email=ci@primjer.invalid", ...args], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
  const commit = (path: string, text: string): string => {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
    git("add", path);
    git("commit", "-q", "-m", path);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  const base = commit(DOC, "a\n");
  const test = commit(UNIT, "b\n");
  const docs = commit(DOC, "c\n");
  const pg = commit("server/http/x.pg.integration.test.ts", "d\n");
  const pr = (baseSha: string, headSha: string, headRef?: string, baseRef = "main") =>
    ciProfile({ eventName: "pull_request", baseRef, headRef, baseSha, headSha, cwd: dir });

  it("a pull request into main with only test files is nodb", () => {
    expect(pr(base, test, "migracija/wpisac-zadatak")).toBe("nodb");
    expect(pr(base, docs, "migracija/wpisac-zadatak")).toBe("nodb");
  });

  it("a database test in the pull request is full", () => {
    expect(pr(base, pg, "migracija/wpisac-zadatak")).toBe("full");
    expect(pr(docs, pg, "migracija/wpisac-zadatak")).toBe("full");
  });

  it("a train is full, even for documents only", () => {
    for (const headRef of ["vlak/srv-1", "vlak/"]) {
      expect(pr(base, test, headRef)).toBe("full");
      expect(pr(test, docs, headRef)).toBe("full");
    }
    // Not a train: only the exact vlak/ prefix.
    expect(pr(base, test, "Vlak/srv-1")).toBe("nodb");
    expect(pr(base, test, "migracija/vlak/srv-1")).toBe("nodb");
  });

  it("without a head branch, or into the migration base, never nodb", () => {
    expect(pr(base, test)).toBe("full");
    expect(pr(base, test, "")).toBe("full");
    expect(pr(base, test, "migracija/wpisac-zadatak", "migracija/kopija-ductus-backend")).toBe(
      "full",
    );
    // Documents keep their profile without a head branch (an older workflow).
    expect(pr(test, docs)).toBe("docs");
    expect(pr(test, docs, undefined, "migracija/kopija-ductus-backend")).toBe("docs");
  });

  it("push to main or the migration base is full without reading git", () => {
    for (const baseRef of ["main", "migracija/kopija-ductus-backend"]) {
      expect(
        ciProfile({ eventName: "push", baseRef, headRef: "x", baseSha: base, headSha: test }),
      ).toBe("full");
    }
  });
});
