// SRV-LEFTHOOK-DUGI-RED: the pre-commit format step (lefthook.yml). It formats the
// staged files with Prettier and stages the result again, exactly like the old
// `prettier --write {staged_files}` command, but the file list goes to Prettier in
// parts and without a shell. On Windows `pnpm exec prettier <900 paths>` goes
// through the `.cmd` shim of cmd.exe, which stops at about 8 000 characters
// ("The command line is too long"), for example when a merge of main stages
// hundreds of files. Here Node starts Prettier's own script directly (no shim) with
// at most MAX_CHARS of paths per run, so the length of the command never depends on
// the size of the commit. Nothing is weakened: every staged file is still
// formatted, files that .prettierignore lists are still skipped, and a file
// Prettier cannot parse still fails the commit.
//
//   node scripts/format-staged.ts
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Characters of paths per Prettier or git run; far below the 8 191 of cmd.exe. */
export const MAX_CHARS = 4000;
/** Paths per run, so one run stays quick even with many short names. */
export const MAX_FILES = 200;

/** Splits paths into parts whose joined length (with spaces) fits the budget. */
export function chunk(
  files: readonly string[],
  maxChars: number = MAX_CHARS,
  maxFiles: number = MAX_FILES,
): string[][] {
  const parts: string[][] = [];
  let current: string[] = [];
  let size = 0;
  for (const file of files) {
    const added = file.length + 1;
    if (current.length > 0 && (size + added > maxChars || current.length >= maxFiles)) {
      parts.push(current);
      current = [];
      size = 0;
    }
    current.push(file);
    size += added;
  }
  if (current.length > 0) parts.push(current);
  return parts;
}

/** Added, copied, modified and renamed staged files, as git prints them (NUL separated). */
export function stagedFiles(cwd: string): string[] {
  const out = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"], {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return out.split("\0").filter((file) => file !== "");
}

/** Prettier's own script, started with Node: no `.cmd` shim, so no 8k limit. */
export function prettierScript(cwd: string): string {
  return path.join(cwd, "node_modules", "prettier", "bin", "prettier.cjs");
}

/** Formats and re-stages the staged files; returns the exit code of the hook. */
export function main(cwd: string = process.cwd()): number {
  const files = stagedFiles(cwd);
  for (const part of chunk(files)) {
    const run = spawnSync(
      process.execPath,
      [prettierScript(cwd), "--write", "--ignore-unknown", ...part],
      { cwd, stdio: "inherit" },
    );
    if (run.status !== 0) return run.status ?? 1;
    execFileSync("git", ["add", "--", ...part], { cwd, stdio: "inherit" });
  }
  return 0;
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
