import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { LEFT_OUT, RECORD, testedRun } from "./tested.ts";

const REPO = "o/r";
const [PUSHED, BEFORE, HEAD, MERGE, OLDER, TREE] = ["a", "b", "c", "d", "e", "f"].map((digit) =>
  digit.repeat(40),
) as [string, string, string, string, string, string];
const commit = (tree: string, ...parents: string[]) => ({
  tree: { sha: tree },
  parents: parents.map((sha) => ({ sha })),
});
const record = (sha: string, ref = "refs/pull/7/merge", repo = REPO) => ({
  path: `${repo}/${RECORD}@${sha}`,
  sha,
  ref,
});
const RUN = {
  id: 1,
  path: ".github/workflows/ci.yml",
  event: "pull_request",
  conclusion: "success",
  head_sha: HEAD,
  html_url: "https://example.test/runs/1",
  head_repository: { full_name: REPO },
  referenced_workflows: [record(MERGE)],
};
const PULL = { number: 7, merge_commit_sha: PUSHED, head: { sha: HEAD } };
const passed = (attempt = 1, conclusion = "success") =>
  LEFT_OUT.map((name) => ({ name, conclusion, run_attempt: attempt }));

type World = {
  pushed: unknown;
  merge: unknown;
  pulls: unknown[];
  runs: unknown[];
  jobs: unknown[];
  total?: number;
};
const GOOD: World = {
  pushed: commit(TREE, BEFORE),
  merge: commit(TREE, BEFORE, HEAD),
  pulls: [PULL],
  runs: [RUN],
  jobs: passed(),
};
/** What the GitHub API answers in a world, by path; any other path throws. */
function answers({ pushed, merge, pulls, runs, jobs, total }: World): Record<string, unknown> {
  return {
    [`repos/${REPO}/git/commits/${PUSHED}`]: pushed,
    [`repos/${REPO}/git/commits/${MERGE}`]: merge,
    [`repos/${REPO}/commits/${PUSHED}/pulls`]: pulls,
    [`repos/${REPO}/actions/runs?event=pull_request&status=success&head_sha=${HEAD}&per_page=100`]:
      { workflow_runs: runs },
    [`repos/${REPO}/actions/runs/1/jobs?filter=all&per_page=100`]: {
      total_count: total ?? jobs.length,
      jobs,
    },
  };
}
const find = (change: Partial<World> = {}) => {
  const known = answers({ ...GOOD, ...change });
  return testedRun(
    (path) => {
      if (!Object.hasOwn(known, path)) throw new Error(`404 ${path}`);
      return known[path];
    },
    REPO,
    PUSHED,
  );
};

describe("testedRun", () => {
  it("finds the run that tested the pushed tree", () => {
    expect(find()).toBe(RUN.html_url);
    expect(find({ runs: [{ ...RUN, referenced_workflows: [] }, RUN] })).toBe(RUN.html_url);
  });

  it.each<[string, Partial<World>]>([
    ["main moved on after the run", { merge: commit(TREE, OLDER, HEAD) }],
    ["the run tested another tree", { merge: commit(OLDER, BEFORE, HEAD) }],
    ["the merge is of another head", { merge: commit(TREE, BEFORE, OLDER) }],
    ["the record is not a merge", { merge: commit(TREE, BEFORE) }],
    ["the push has no pull request", { pulls: [] }],
    [
      "the pull request merged as another commit",
      { pulls: [{ ...PULL, merge_commit_sha: OLDER }] },
    ],
    ["two pull requests claim the commit", { pulls: [PULL, { ...PULL, number: 8 }] }],
    ["there is no run", { runs: [] }],
    ["the run is of another workflow", { runs: [{ ...RUN, path: ".github/workflows/x.yml" }] }],
    ["the run is of another event", { runs: [{ ...RUN, event: "push" }] }],
    ["the run did not succeed", { runs: [{ ...RUN, conclusion: "failure" }] }],
    ["the run is of another head", { runs: [{ ...RUN, head_sha: OLDER }] }],
    ["the run is of a fork", { runs: [{ ...RUN, head_repository: { full_name: "x/r" } }] }],
    ["the fork is gone", { runs: [{ ...RUN, head_repository: null }] }],
    ["nothing is recorded", { runs: [{ ...RUN, referenced_workflows: undefined }] }],
    [
      "two commits are recorded",
      { runs: [{ ...RUN, referenced_workflows: [record(MERGE), record(OLDER)] }] },
    ],
    [
      "the record is of another pull request",
      { runs: [{ ...RUN, referenced_workflows: [record(MERGE, "refs/pull/8/merge")] }] },
    ],
    [
      "the record is of another repository",
      { runs: [{ ...RUN, referenced_workflows: [record(MERGE, undefined, "x/r")] }] },
    ],
    ["a job is missing (docs, nodb)", { jobs: passed().slice(1) }],
    [
      "a job was skipped",
      { jobs: [...passed().slice(1), { ...passed()[0]!, conclusion: "skipped" }] },
    ],
    ["a newer attempt failed", { jobs: [...passed(), ...passed(2, "failure")] }],
    ["the list of jobs is not whole", { total: 101 }],
  ])("finds none when %s", (_name, change) => {
    expect(find(change)).toBeNull();
  });

  it("takes the newest attempt of a job", () => {
    expect(find({ jobs: [...passed(1, "failure"), ...passed(2)] })).toBe(RUN.html_url);
    // A partial re-run lists only what it ran again.
    const again = [{ ...passed(2)[0]! }];
    const first = passed().map((job, i) => (i === 0 ? { ...job, conclusion: "failure" } : job));
    expect(find({ jobs: [...first, ...again] })).toBe(RUN.html_url);
  });
});

describe("the step", () => {
  const run = (world: Record<string, unknown>) => {
    const dir = mkdtempSync(join(tmpdir(), "tested-"));
    try {
      writeFileSync(join(dir, "world.json"), JSON.stringify(world));
      const gh = `#!${process.execPath}\nconst world = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(join(dir, "world.json"))}, "utf8"));\nconst answer = world[process.argv[3]];\nif (process.argv[2] !== "api" || answer === undefined) process.exit(1);\nprocess.stdout.write(JSON.stringify(answer));\n`;
      writeFileSync(join(dir, "gh"), gh);
      chmodSync(join(dir, "gh"), 0o755);
      return spawnSync(process.execPath, [resolve(import.meta.dirname, "tested.ts")], {
        encoding: "utf8",
        env: Object.fromEntries([
          ["PATH", dir],
          ["REPO", REPO],
          ["SHA", PUSHED],
        ]) as NodeJS.ProcessEnv,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("prints the profile and names the run", () => {
    const { status, stdout, stderr } = run(answers(GOOD));
    expect([status, stdout]).toEqual([0, "profile=tested\n"]);
    expect(stderr).toContain(RUN.html_url);
  });

  it("prints nothing, and does not fail, when it finds none or cannot read", () => {
    for (const world of [answers({ ...GOOD, runs: [] }), {}]) {
      const { status, stdout, stderr } = run(world);
      expect([status, stdout]).toEqual([0, ""]);
      expect(stderr).toContain("izvodi se sve");
    }
  });
});
