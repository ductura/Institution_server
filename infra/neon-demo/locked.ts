import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { migrationMain, parseArgs, type LockClient } from "../../scripts/db/index.ts";
import { DEMO_REFUSAL, requireDemoSource } from "./source-pin.ts";

export async function checkLockedPrefix(client: LockClient) {
  requireDemoSource();
  const expected = readFileSync(new URL("../../db/main/migrations.sum", import.meta.url), "utf8")
    .trim()
    .split("\n")
    .slice(0, 617)
    .map((row) => row.split(/\s+/)[1]!.split("_")[0]);
  await client.query("SET statement_timeout = 15000");
  await client.query("SET ROLE ductus_migrator");
  const result = (await client.query(
    "SELECT version FROM public.schema_migrations ORDER BY version",
  )) as { rows: { version: string }[] };
  if (
    result.rows.length !== expected.length ||
    result.rows.some((row, i) => row.version !== expected[i])
  )
    throw Error(DEMO_REFUSAL);
  await client.query("RESET ROLE");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  const { HOST } = await import("./osvjezi.ts");
  const target = parseArgs(args);
  if (typeof target === "string" || target.database.name !== "main") throw Error(DEMO_REFUSAL);
  const url = new URL(target.url);
  if (
    url.hostname !== "127.0.0.1" &&
    (url.host !== HOST || url.searchParams.get("sslmode") !== "require")
  )
    throw Error(DEMO_REFUSAL);
  process.exitCode = await migrationMain(args, checkLockedPrefix);
}
