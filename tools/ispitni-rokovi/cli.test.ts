import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseCliArgs } from "./cli.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const main = fileURLToPath(new URL("./main.ts", import.meta.url));
const docs = readFileSync(join(root, "docs/tools/ispitni-rokovi.md"), "utf8");
const scripts = (
  JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  }
).scripts;

/** Every `pnpm <script> …` line of the documentation, split into script and arguments. */
const documented = docs
  .split("\n")
  .filter((line) => line.startsWith("pnpm "))
  .map((line) => line.trim().split(/\s+/).slice(1));

const runMain = (args: string[]) =>
  spawnSync(process.execPath, [main, ...args], { cwd: root, encoding: "utf8", timeout: 60_000 });

describe("command line", () => {
  it("documents a command that exists and whose arguments the tool accepts", () => {
    expect(documented.length).toBeGreaterThan(0);
    for (const [script, ...args] of documented) {
      expect(scripts[script ?? ""]).toBe("node tools/ispitni-rokovi/main.ts");
      // pnpm passes the arguments on as written, with or without a separating `--`.
      for (const argv of [args, ["--", ...args.filter((a) => a !== "--")]]) {
        expect(parseCliArgs(argv)).toEqual({ out: "rokovi-izlaz", only: "erf,fpz" });
      }
    }
  });

  it("still refuses an unknown option or a stray positional argument", () => {
    expect(() => parseCliArgs(["--izlaz", "x"])).toThrow();
    expect(() => parseCliArgs(["--out", "x", "suvišno"])).toThrow();
    expect(() => parseCliArgs(["--", "--", "--out", "x"])).toThrow();
  });

  it("runs main.ts with a leading `--` and writes the report (source without a URL, no network)", () => {
    const out = mkdtempSync(join(tmpdir(), "rokovi-cli-"));
    const result = runMain(["--", "--out", out, "--only", "agronomski-fakultet"]);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const report = JSON.parse(readFileSync(join(out, "izvjestaj.json"), "utf8")) as {
      faculties: { key: string; status: string; manualReasons: string[] }[];
    };
    expect(report.faculties).toEqual([
      expect.objectContaining({
        key: "agronomski-fakultet",
        status: "manual",
        manualReasons: ["izvor nije pronađen"],
      }),
    ]);
  });

  it("stops on an unknown `--only` key instead of collecting nothing", () => {
    const out = mkdtempSync(join(tmpdir(), "rokovi-cli-"));
    const result = runMain(["--out", out, "--only", "erf,nepostoji"]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("nepoznat izvor (nepostoji)");
  });
});
