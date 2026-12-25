// CI-MAIN-JEDAN, review of #1995: every push to main since the base, one after
// the other. Two quick merges are each compared with the last commit that
// passed, never with one another, when the first check is late, cancelled or
// never started. So each commit is compared here with the newest good one before
// it: a bad commit is never the base, main stays red until it is repaired, and
// the repair is green. Read from git objects; no run of another push is asked.
//
//   node scripts/db/migrations-history.ts --base SHA
import { execFileSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { DATABASES } from "./databases.ts";
import { checkBase, checkOrder, checkVersions, readBase } from "./migrations-ledger.ts";

type State = ReadonlyMap<string, Map<string, Buffer>>;
const DIRS = DATABASES.map((entry) => entry.migrationsDir);

const stateAt = (sha: string): State => new Map(DIRS.map((dir) => [dir, readBase(sha, dir)]));

const errorsBetween = (good: State, next: State): string[] =>
  DIRS.flatMap((dir) => {
    const [before, after] = [good.get(dir)!, next.get(dir)!];
    return [
      ...checkVersions(after, dir),
      ...checkBase(before, after, dir),
      ...checkOrder(before, after, dir),
    ];
  });

/** The commits after `base` up to `head` that change a migration, oldest first. */
function changesSince(base: string, head: string): string[] {
  const args = ["rev-list", "--first-parent", "--reverse", `${base}..${head}`, "--", ...DIRS];
  return execFileSync("git", args, { encoding: "utf8" }).split("\n").filter(Boolean);
}

/** Why `head` is not good, or nothing: its last change against the newest good commit before it. */
export function historyErrors(base: string, head = "HEAD"): string[] {
  let good = stateAt(base);
  let errors: string[] = [];
  for (const sha of changesSince(base, head)) {
    const next = stateAt(sha);
    errors = errorsBetween(good, next).map((error) => `${sha.slice(0, 12)}: ${error}`);
    if (errors.length === 0) good = next;
  }
  return errors;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [flag, base = "", ...rest] = process.argv.slice(2);
    if (flag !== "--base" || rest.length > 0)
      throw new Error("usage: migrations-history.ts --base <sha>");
    const errors = historyErrors(base);
    for (const error of errors) console.error(error);
    if (errors.length > 0) process.exitCode = 1;
    else console.log(`every change since ${base.slice(0, 12)} is good`);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
