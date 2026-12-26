// DAN-1634: the daily look for a new Lekta release only reads and keeps a patch; a person reviews the
// rules in a pull request. It never pushes, opens or merges anything and stays out of ci-ok.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { jobsFor } from "./index.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const read = (path: string): string => readFileSync(resolve(ROOT, path), "utf8");
const WORKFLOW = read(".github/workflows/lekta-izdanje.yml");

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
};
type Workflow = {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, { if?: string; steps: Step[] }>;
};
const workflow = parse(WORKFLOW) as Workflow;
const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);
const step = (name: string): Step => {
  const found = steps.find((s) => s.name === name);
  if (found === undefined) throw new Error(`no step ${name}`);
  return found;
};

describe("lekta-izdanje.yml", () => {
  it("runs daily and by hand, on main only", () => {
    expect(Object.keys(workflow.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect(Object.values(workflow.jobs).map((job) => job.if)).toEqual([
      "github.ref == 'refs/heads/main'",
    ]);
  });

  it("reads only: no write permission, no secret, no push, no pull request", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect([...WORKFLOW.matchAll(/permissions:/g)]).toHaveLength(1);
    expect(WORKFLOW).not.toMatch(/: write\b|write-all|secrets\.|git push|gh pr|\/pulls\b/);
    const checkout = steps.find((s) => s.uses?.startsWith("actions/checkout@"));
    expect(checkout?.with).toEqual({ "persist-credentials": false });
    for (const s of steps) expect(s.run ?? "").not.toContain("${{");
  });

  it("pins every action to a full commit SHA", () => {
    const uses = steps.flatMap((s) => (s.uses === undefined ? [] : [s.uses]));
    expect(uses).toHaveLength(4);
    for (const action of uses) expect(action).toMatch(/^[a-z0-9-]+\/[a-z0-9-]+@[0-9a-f]{40}$/);
  });

  it("does nothing more without a new release", () => {
    const after = steps.slice(steps.indexOf(step("Preuzmi zadnje izdanje")) + 1);
    expect(after).toHaveLength(4);
    for (const s of after) expect(s.if).toBe("steps.izdanje.outputs.novo == 'true'");
  });

  it("runs only scripts and tests that exist", () => {
    const paths = steps.flatMap(
      (s) => (s.run ?? "").match(/\b(?:scripts|server|tests)\/[\w./-]+/g) ?? [],
    );
    expect(paths.length).toBeGreaterThan(8);
    for (const path of paths)
      expect(
        existsSync(resolve(ROOT, path)) || existsSync(resolve(ROOT, `${path}.integration.test.ts`)),
        path,
      ).toBe(true);
  });

  it("is not part of ci-ok", () => {
    expect(read(".github/workflows/ci.yml")).not.toMatch(/lekta-izdanje/);
    expect(jobsFor("full").join(" ")).not.toMatch(/lekta/i);
  });
});

describe("its steps", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lekta-izdanje-"));
    mkdirSync(join(dir, "bin"));
    mkdirSync(join(dir, "lekta-izdanje"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** Runs a step as GitHub does, with `pnpm` replaced by a script. */
  function run(name: string, env: Record<string, string>, pnpm = "exit 0") {
    writeFileSync(join(dir, "bin/pnpm"), `#!/bin/bash\n${pnpm}\n`, { mode: 0o755 });
    const output = join(dir, "output");
    writeFileSync(output, "");
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", step(name).run ?? ""], {
      cwd: dir,
      env: {
        ["PATH"]: `${join(dir, "bin")}:${process.env["PATH"] ?? ""}`,
        ["RUNNER_TEMP"]: dir,
        ["GITHUB_OUTPUT"]: output,
        ...env,
      },
      encoding: "utf8",
    });
    return { status: result.status, output: readFileSync(output, "utf8") };
  }

  it("records a failed test although tee succeeds, and still goes on to keep the patch", () => {
    expect(run("Čuvari paketa", {})).toEqual({ status: 0, output: "result=prošli\n" });
    const failed = run("Čuvari paketa", {}, 'case "$*" in *integration*) exit 1;; esac');
    expect(failed).toEqual({ status: 0, output: "result=pali\n" });
  });

  it("is red unless the tests passed", () => {
    expect(run("Testovi odlučuju o ishodu", { ["GUARDS"]: "prošli" }).status).toBe(0);
    expect(run("Testovi odlučuju o ishodu", { ["GUARDS"]: "pali" }).status).toBe(1);
    expect(run("Testovi odlučuju o ishodu", { ["GUARDS"]: "" }).status).toBe(1);
  });
});
