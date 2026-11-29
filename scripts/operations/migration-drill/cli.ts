// `pnpm db:migration-drill <version>`: the local migration drill
// (POG-MIGRACIJE; drill.ts, docs/OPERATIONS.md §4). Migrates a throwaway
// database of the local cluster to <version>, fills it, copies it, migrates it
// to HEAD and restores the copy, which must equal the state at <version>.
//
//   DUCTURA_DRILL_URL   superuser URL of the local cluster
//                       (default: the local stack, 127.0.0.1:54329)
//   DUCTURA_PG_BIN_DIR  directory of pg_dump and pg_restore (default PATH)
//
// Exit 0: the restore equals the state at <version>. Exit 1: a step failed or
// differs. Exit 2: refused (not a loopback cluster, unknown version); nothing
// was created. The URL is never printed.
import { pathToFileURL } from "node:url";

import { PG_BIN_DIR_ENV } from "../backup/index.ts";
import { runMigrationDrill, type DrillProblem } from "./drill.ts";

export const DRILL_URL_ENV = "DUCTURA_DRILL_URL";
/** The superuser of the local stack (compose.yaml, CI): a public local-only value, no secret. */
export const LOCAL_CLUSTER_URL = "postgres://ductus:ductus-local-only@127.0.0.1:54329/postgres";

const REFUSED: readonly DrillProblem[] = [
  "target_not_local",
  "version_invalid",
  "version_unknown",
  "version_not_older",
];

type Env = Readonly<Record<string, string | undefined>>;

export async function main(
  argv: readonly string[],
  env: Env,
  write: (line: string) => void,
): Promise<number> {
  if (argv.length !== 1 || argv[0] === undefined) {
    write("usage: db:migration-drill <version>   (a version of db/main/migrations below HEAD)");
    return 2;
  }
  const report = await runMigrationDrill({
    clusterUrl: env[DRILL_URL_ENV] || LOCAL_CLUSTER_URL,
    version: argv[0],
    pgBinDir: env[PG_BIN_DIR_ENV] || undefined,
    write,
  });
  write(JSON.stringify(report));
  if (report.ok) return 0;
  return REFUSED.includes(report.problem) ? 2 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2), process.env, (line) =>
    process.stdout.write(`${line}\n`),
  );
}
