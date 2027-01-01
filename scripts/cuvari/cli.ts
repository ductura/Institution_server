// `pnpm cuvari`: the checks that fail because of somebody else's file, before a push.
// The list is in guards.ts, what each state means is in README.md.
import { execFile } from "node:child_process";
import process from "node:process";
import { promisify } from "node:util";

import { connectLockClient } from "../../server/database/index.ts";
import { databaseNamed, DATABASES, readMigrations, versionOf } from "../db/index.ts";
import { COMPOSE_DATABASE_URL } from "../lokalno/index.ts";
import { exitCode, report, runGuards, type World } from "./index.ts";

const run = promisify(execFile);
const options = { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 } as const;

const git = async (...args: string[]): Promise<string> =>
  (await run("git", args, options)).stdout.trim();

/** The answer, or null when git refuses. */
const gitOrNull = (...args: string[]): Promise<string | null> => git(...args).catch(() => null);

async function node(args: readonly string[]): Promise<{ code: number; output: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [...args], options);
    return { code: 0, output: stdout + stderr };
  } catch (error) {
    const { stdout = "", stderr = "", message } = error as Error & Record<string, string>;
    return { code: 1, output: stdout + stderr || message };
  }
}

async function addedMigrations(base: string): Promise<string[]> {
  const names = await Promise.all(
    DATABASES.map(async ({ migrationsDir }) => {
      const known = new Set(
        (await git("ls-tree", "--name-only", base, "--", `${migrationsDir}/`)).split("\n"),
      );
      return [...readMigrations(migrationsDir).keys()]
        .map((name) => `${migrationsDir}/${name}`)
        .filter((file) => !known.has(file));
    }),
  );
  return names.flat();
}

/** The tests need the main database with exactly the migrations of this checkout. */
async function databaseProblem(): Promise<string | null> {
  let applied: Set<string | undefined>;
  try {
    // One quick attempt: a missing database is an answer here, not a reason to wait.
    const client = await connectLockClient(process.env.DATABASE_URL ?? COMPOSE_DATABASE_URL, {
      attempts: 1,
      connectTimeoutMs: 2000,
    });
    // A connection lost after the query must not end the process.
    client.on("error", () => undefined);
    try {
      const { rows } = await client.query<{ version: string }>(
        "SELECT version::text AS version FROM public.schema_migrations",
      );
      applied = new Set(rows.map(({ version }) => version));
    } finally {
      await client.end().catch(() => undefined);
    }
  } catch {
    return "lokalna baza ne odgovara (pnpm db:up ili pnpm db:up:native)";
  }
  const here = [...readMigrations(databaseNamed("main").migrationsDir).keys()].map(versionOf);
  const missing = here.filter((version) => !applied.has(version)).length;
  const extra = [...applied].filter((version) => !here.includes(version)).length;
  return missing + extra === 0
    ? null
    : `lokalna baza nema iste migracije kao ova grana (nedostaje ${missing}, viška ${extra})`;
}

const started = Date.now();
const fetched = await gitOrNull("fetch", "--quiet", "origin", "main");
const base = await gitOrNull("rev-parse", "--verify", "--quiet", "origin/main^{commit}");
if (fetched === null)
  console.log("Upozorenje: git fetch nije uspio, uspoređujem sa zadnjim poznatim mainom.");
else if ((await gitOrNull("merge-base", "--is-ancestor", "origin/main", "HEAD")) === null)
  console.log(
    "Upozorenje: grana nema zadnji main. Pad od spoja vidi se tek kad main spojiš u privremenu granu i ondje pokreneš pnpm cuvari.",
  );

const world: World = {
  node,
  base,
  branch: (await gitOrNull("branch", "--show-current")) ?? "",
  api: async (path) => JSON.parse((await run("gh", ["api", path], options)).stdout) as unknown,
  addedMigrations: () => addedMigrations(base ?? "HEAD"),
  databaseProblem,
};
const results = await runGuards(world);
console.log(report(results));
console.log(`${Math.round((Date.now() - started) / 1000)} s`);
process.exitCode = exitCode(results);
