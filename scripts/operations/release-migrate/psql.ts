// psql through the Launch of server/backup (POG-MIGRACIJE): the operations
// scripts never load the database driver (it stays behind server/database,
// PLAN §3 rule 4), as server/backup reads the dbmate version with psql. The
// password goes to the child only as PGPASSWORD, never in argv, and the child
// gets no other PG* variable (processLaunch).
import { join } from "node:path";

import type { Launch } from "../../../server/backup/index.ts";

export type PsqlTarget = {
  /** postgres:// URL without a password and without role=. */
  url: string;
  password?: string | undefined;
};

export type PsqlResult = { code: number; stdout: string; stderr: string };

const MAX_OUTPUT = 64 * 1024 * 1024;

/**
 * Runs the `commands` (each a --command, in order, ON_ERROR_STOP) or, with
 * `input`, the script on stdin; tuples only, unaligned, quiet. Resolves with
 * the exit code and the output; never rejects.
 */
export function runPsql(
  launch: Launch,
  pgBinDir: string | undefined,
  target: PsqlTarget,
  commands: readonly string[],
  input?: string,
): Promise<PsqlResult> {
  const psql = pgBinDir === undefined || pgBinDir === "" ? "psql" : join(pgBinDir, "psql");
  const args = [
    "--no-psqlrc",
    "--no-password",
    "--tuples-only",
    "--no-align",
    "--quiet",
    "--set=ON_ERROR_STOP=1",
    `--dbname=${target.url}`,
    ...(input === undefined ? commands.map((command) => `--command=${command}`) : ["--file=-"]),
  ];
  return new Promise((resolve) => {
    let child: ReturnType<Launch>;
    try {
      child = launch(
        psql,
        args,
        target.password === undefined ? {} : { PGPASSWORD: target.password },
      );
    } catch {
      resolve({ code: 1, stdout: "", stderr: "psql could not start" });
      return;
    }
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (stdout.length < MAX_OUTPUT) stdout += chunk;
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
    child.once("error", () => resolve({ code: 1, stdout, stderr }));
    child.once("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}
