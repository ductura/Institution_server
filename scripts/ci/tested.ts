// Whether a pull request's CI already passed exactly what a push brings to main.
// Usage (job scope, a push to main, first attempt):
//   REPO=o/r SHA=<commit> GH_TOKEN=… node scripts/ci/tested.ts >> "$GITHUB_OUTPUT"
//
// Prints profile=tested when it did, and nothing otherwise: the profile then
// stays full. Any error also means full, so a doubt never leaves a job out.
//
// Only GitHub's own records count, never something the run wrote: the run
// names the merge commit it started on in referenced_workflows, because ci.yml
// calls a workflow of this repository (tested-commit.yml). That commit must
// have the tree of the pushed one, so the tests and ci.yml itself were the same.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CI = ".github/workflows/ci.yml";
export const RECORD = ".github/workflows/tested-commit.yml";
/** The jobs the profile tested leaves out; each must have passed in the pull request. */
export const LEFT_OUT: readonly string[] = [
  ...[1, 2, 3, 4].map((leg) => `Provjere i testovi (${leg}/4)`),
  ...[1, 2, 3, 4, 5].map((leg) => `PostgreSQL i pgTAP (${leg}/5)`),
];

type Commit = { tree: { sha: string }; parents: { sha: string }[] };
type Pull = { number: number; merge_commit_sha: string | null; head: { sha: string } };
type Run = {
  id: number;
  path: string;
  event: string;
  conclusion: string | null;
  head_sha: string;
  html_url: string;
  head_repository: { full_name: string } | null;
  referenced_workflows?: { path: string; sha: string; ref?: string }[];
};
type Job = { name: string; conclusion: string | null; run_attempt: number };
/** Reads one path of the GitHub API. */
export type Api = (path: string) => unknown;

/** The merge commit GitHub recorded for a run of a pull request, or null when it is not certain. */
function testedCommit(run: Run, repo: string, pull: number): string | null {
  const commits = (run.referenced_workflows ?? [])
    .filter((w) => w.path === `${repo}/${RECORD}@${w.sha}` && w.ref === `refs/pull/${pull}/merge`)
    .map((w) => w.sha);
  return commits.length === 1 ? commits[0]! : null;
}

/** Whether the newest attempt of every job in LEFT_OUT succeeded. */
function allPassed(jobs: readonly Job[]): boolean {
  return LEFT_OUT.every((name) => {
    const attempts = jobs.filter((job) => job.name === name);
    const newest = Math.max(...attempts.map((job) => job.run_attempt));
    const last = attempts.filter((job) => job.run_attempt === newest);
    return last.length === 1 && last[0]!.conclusion === "success";
  });
}

/** The address of a successful pull request run that tested the tree of `sha`, or null. */
export function testedRun(api: Api, repo: string, sha: string): string | null {
  const commit = (id: string) => api(`repos/${repo}/git/commits/${id}`) as Commit;
  const pushed = commit(sha);
  const pulls = (api(`repos/${repo}/commits/${sha}/pulls`) as Pull[]).filter(
    (pull) => pull.merge_commit_sha === sha,
  );
  if (pulls.length !== 1) return null;
  const { number, head } = pulls[0]!;
  const { workflow_runs: runs } = api(
    `repos/${repo}/actions/runs?event=pull_request&status=success&head_sha=${head.sha}&per_page=100`,
  ) as { workflow_runs: Run[] };
  for (const run of runs) {
    if (run.path !== CI || run.event !== "pull_request" || run.conclusion !== "success") continue;
    if (run.head_sha !== head.sha || run.head_repository?.full_name !== repo) continue;
    const tested = testedCommit(run, repo, number);
    if (tested === null) continue;
    const { tree, parents } = commit(tested);
    // The merge of this head into the very commit of main that came before the push.
    if (parents.length !== 2 || parents[1]!.sha !== head.sha) continue;
    if (parents[0]!.sha !== pushed.parents[0]?.sha || tree.sha !== pushed.tree.sha) continue;
    const { total_count: total, jobs } = api(
      `repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`,
    ) as { total_count: number; jobs: Job[] };
    if (total === jobs.length && allPassed(jobs)) return run.html_url;
  }
  return null;
}

const gh: Api = (path) =>
  JSON.parse(
    execFileSync("gh", ["api", path], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
    }),
  );

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { REPO: repo = "", SHA: sha = "", GITHUB_STEP_SUMMARY: summary } = process.env;
  let run: string | null = null;
  try {
    run = testedRun(gh, repo, sha);
  } catch (error) {
    const reason = String(error instanceof Error ? error.message : error).split("\n")[0]!;
    process.stderr.write(`Provjera nije uspjela, izvodi se sve: ${reason}\n`);
  }
  if (run === null) {
    process.stderr.write("Isti sadržaj nije dokazano prošao u PR-u: izvodi se sve.\n");
  } else {
    const text = `Isti sadržaj već je prošao u PR-u (${run}). Preskače se: ${LEFT_OUT.join(", ")}.\n`;
    process.stderr.write(text);
    if (summary) appendFileSync(summary, text);
    process.stdout.write("profile=tested\n");
  }
}
