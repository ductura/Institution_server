// CodeQL runs on main, weekly and on pull requests that change code, outside draft;
// its paths cover CRITICAL_PATHS.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { CRITICAL_PATHS } from "../engineering/index.ts";

const WORKFLOW = readFileSync(
  resolve(import.meta.dirname, "../../.github/workflows/codeql.yml"),
  "utf8",
);
type Step = { uses: string; with: Record<string, unknown> };
const workflow = parse(WORKFLOW) as {
  on: Record<string, unknown>;
  permissions: unknown;
  concurrency: Record<string, string>;
  jobs: {
    analyze: {
      if: string;
      permissions: unknown;
      strategy: { matrix: { language: string[] } };
      steps: Step[];
    };
  };
};
const { analyze } = workflow.jobs;
const pull = workflow.on["pull_request"] as { paths: string[] };

describe("codeql.yml", () => {
  it("scans every push to main and every week, without a path filter", () => {
    expect(workflow.on["push"]).toEqual({ branches: ["main"] });
    expect(workflow.on["schedule"]).toHaveLength(1);
    expect(workflow.concurrency["cancel-in-progress"]).toBe(
      "${{ github.event_name == 'pull_request' }}",
    );
  });

  it("scans a pull request on every critical path that holds code, outside draft", () => {
    // The whole trigger, so that no path, exclusion or event type changes unnoticed.
    expect(pull).toEqual({
      branches: ["main"],
      types: ["opened", "synchronize", "reopened", "ready_for_review"],
      paths: [
        "server/**",
        "scripts/**",
        "infra/**",
        "packages/**",
        "db/main/local/**",
        ".github/**",
      ],
    });
    // CodeQL reads no SQL and no Markdown.
    const code = CRITICAL_PATHS.filter((path) => !/^db\/|\.md$/.test(path));
    const covers = (path: string) =>
      pull.paths.some(
        (have) => have === path || (have.endsWith("/**") && path.startsWith(have.slice(0, -2))),
      );
    expect(code.length).toBeGreaterThan(5);
    expect(code.filter((path) => !covers(path))).toEqual([]);
    expect(analyze.if).toBe(
      "${{ github.event_name != 'pull_request' || !github.event.pull_request.draft }}",
    );
  });

  it("pins its actions, keeps no credentials and may write only scan results", () => {
    expect(Object.keys(workflow.jobs)).toEqual(["analyze"]);
    expect(analyze.strategy.matrix.language).toEqual(["actions", "javascript-typescript"]);
    for (const step of analyze.steps) {
      expect(step.uses).toMatch(/^[a-z-]+\/[a-z-]+(\/[a-z]+)?@[0-9a-f]{40}$/);
    }
    expect(analyze.steps[0]?.with).toEqual({ "persist-credentials": false });
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(analyze.permissions).toEqual({ contents: "read", "security-events": "write" });
    expect(WORKFLOW).not.toMatch(/pull_request_target|workflow_run|secrets\./);
  });
});
