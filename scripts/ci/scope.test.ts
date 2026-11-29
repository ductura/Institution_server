import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ciProfile, classifyDiff, DOCS_ONLY_PATHS, isOrdinaryDoc, jobsFor } from "./index.ts";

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
