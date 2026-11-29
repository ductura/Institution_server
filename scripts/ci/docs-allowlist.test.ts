import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { minimumRisk } from "../engineering/risk-floor.ts";
import { DOCS_ONLY_PATHS } from "./index.ts";

// DOCS-CI-BRZO: a document on DOCS_ONLY_PATHS skips everything in CI but the
// format check and the document links, so nothing else may read it. Every tracked
// file outside docs/**/*.md and the root README.md is searched (READMEs in other
// folders count as readers). A listed path need not exist: deleting a document
// must not fail this test.

const ROOT = resolve(import.meta.dirname, "../..");
const SEGMENT = "[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9_-]+)*";
const LISTABLE = new RegExp(`^docs/(?:${SEGMENT}/)*${SEGMENT}\\.md$`);
// The list and its tests, which name listed documents as examples.
const SELF = new Set([
  "scripts/ci/docs-allowlist.ts",
  "scripts/ci/docs-allowlist.test.ts",
  "scripts/ci/scope.test.ts",
]);
// The CI files that call the profile "docs"; they read no document.
const PROFILE = new Set([
  ".github/workflows/ci.yml",
  "scripts/ci/ci-ok.test.ts",
  "scripts/ci/ci-ok.ts",
  "scripts/ci/scope.ts",
  "scripts/ci/workflow.test.ts",
]);
// Files that name docs/ or a folder under it and were checked by hand: each
// reads only documents named in it (excluded from the list by name), builds a
// temporary repository, invents file names, or is docs-links, which runs in
// the docs profile too.
const DOCS_FOLDER_READERS = [
  "scripts/db/migration-numbers.test.ts",
  "scripts/engineering/floor.test.ts",
  "server/docs-links.test.ts",
  "server/roles/account-permissions-doc.test.ts",
  "server/server-map.test.ts",
  "server/structure.test.ts",
  "server/structure.ts",
  "tests/unit/server-route-inventory.test.ts",
];
// docs or docs/<folder> as a path or a join() part: quoted or after ${…}/, with
// any ./ or ../ in front, ending at a quote, a glob or a template (a quoted file
// name with an extension is not a folder).
const FOLDER = /(?:["'`]|\}\/)(?:\.{1,2}\/)*docs(?:\/[A-Za-z0-9_.-]+)*\/?(?:["'`]|\*|\$\{)/g;
// A glob over Markdown files anywhere, which would read every document.
const MARKDOWN_GLOB = /\*\*\/\*\.md|["'`]\*\.md|\*\*\/\*\.\{[^}]*\bmd\b/;

// A folder itself (docs/plan/kartice, "docs/plan/kartice/", ${ROOT}/docs/plan/kartice),
// not a path under it (a comment that wraps after the slash names its file on
// the next line) and not the same names under another folder.
const folderPattern = (folder: string): RegExp =>
  new RegExp(
    `(?<![A-Za-z0-9_.\\\\-]|[A-Za-z0-9_-]/)${folder.replaceAll(".", "\\.")}(?:/(?=["'\`])|(?=["'\`\\s)\\],;]|$))`,
  );

let modes = new Map<string, string>();
let texts: [string, string][] = [];

beforeAll(() => {
  const staged = execFileSync("git", ["ls-files", "-s", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  modes = new Map(
    staged
      .split("\0")
      .filter(Boolean)
      .map((line) => {
        const [meta = "", path = ""] = line.split("\t");
        return [path, meta.split(" ")[0] ?? ""];
      }),
  );
  texts = [...modes.keys()]
    .filter((path) => path !== "README.md" && !LISTABLE.test(path) && !SELF.has(path))
    .flatMap((path): [string, string][] => {
      try {
        return [[path, readFileSync(resolve(ROOT, path), "latin1")]];
      } catch {
        return [];
      }
    });
}, 120_000);

describe("DOCS_ONLY_PATHS", () => {
  const list = [...DOCS_ONLY_PATHS];

  it("lists exact, plain Markdown paths under docs/, never a README", () => {
    expect(list.length).toBeGreaterThan(0);
    for (const path of list) {
      expect(path, path).toMatch(LISTABLE);
      expect(path.split("/").at(-1), path).not.toBe("README.md");
    }
  });

  it("is written in order, each path once", () => {
    const source = readFileSync(resolve(ROOT, "scripts/ci/docs-allowlist.ts"), "utf8");
    const written = [...source.matchAll(/^ {2}"([^"]+)",$/gm)].map((match) => match[1]);
    expect(written).toEqual(list);
    expect(written).toEqual([...written].sort());
  });

  it("holds no path the review gate counts as critical", () => {
    for (const path of list) expect(minimumRisk([path]).risk, path).not.toBe("critical");
  });

  it("every listed document that exists is a regular file", () => {
    expect(texts.length).toBeGreaterThan(1000);
    for (const path of list) {
      if (modes.has(path)) expect(modes.get(path), path).toBe("100644");
    }
  });

  it("no tracked file outside the documents names a listed document", () => {
    const named = list.flatMap((path) => {
      const name = path.split("/").at(-1)!;
      return texts.filter(([, text]) => text.includes(name)).map(([file]) => `${path} in ${file}`);
    });
    expect(named).toEqual([]);
  });

  it("only known files name the docs folder or a folder under it", () => {
    const readers = texts.filter(
      ([file, text]) =>
        !file.endsWith(".md") &&
        !PROFILE.has(file) &&
        [...text.matchAll(FOLDER)].some(([quoted]) => !/\.[A-Za-z0-9]+["'`]$/.test(quoted)),
    );
    expect(readers.map(([file]) => file).sort()).toEqual(DOCS_FOLDER_READERS);
  });

  it("no code or config file globs every Markdown file", () => {
    const globbing = texts.filter(
      ([file, text]) => !file.endsWith(".md") && MARKDOWN_GLOB.test(text),
    );
    expect(globbing.map(([file]) => file)).toEqual([]);
  });

  it("no tracked file outside the documents names a folder of a listed document", () => {
    const folders = new Set(
      list.flatMap((path) => {
        const parts = path.split("/").slice(0, -1);
        return parts.slice(1).map((_, at) => parts.slice(0, at + 2).join("/"));
      }),
    );
    const named = [...folders].flatMap((folder) =>
      texts
        .filter(([, text]) => folderPattern(folder).test(text))
        .map(([file]) => `${folder} in ${file}`),
    );
    expect(named).toEqual([]);
  });
});
