// ARH-S7: the review before db/main/functions.sum is written again after a
// merge. The ledger names the functions that differ; this command shows how.
// It builds the main database of a base commit in a database of its own, adds
// the migrations that are new in the checkout one at a time and reads every
// function after each, so a body that a later migration puts back is seen even
// when nothing differs at the end.
//
//   node scripts/db/functions-review.ts [--base <ref>] [--url <url>] [--out <file>]
//
// The base (origin/main unless named) is the commit whose ledger was reviewed
// last. The report goes to stdout or to --out. The command changes neither the
// ledger nor the database in the URL, and only takes a server on this machine.
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

import { connectLockClient } from "../../server/database/index.ts";

import {
  APPLICATION_FUNCTIONS,
  checkApplied,
  compareFunctions,
  DEFINITION,
  FUNCTIONS_LEDGER,
  type FunctionRows,
  LOCAL_URL,
  migrationsNaming,
  parseFunctions,
  readFunctions,
} from "./functions-ledger.ts";
import { dbmateArgs } from "./migrate-locked.ts";
import { DIR, readBase, readMigrations } from "./migrations-ledger.ts";

/** signature -> definition, owner, rights and comment as text */
export type FunctionTexts = Map<string, string>;
/** The functions after a migration; the first state is the base. */
export type FunctionState = { migration: string; functions: FunctionTexts };
export type Migrations = Map<string, Buffer>;

export const EDITED = "a changed migration of the base";
const run = promisify(execFile);

type Change = { migration: string; before: string; after: string };

/** The migrations that changed the function, with the text on both sides. */
export function historyOf(signature: string, states: readonly FunctionState[]): Change[] {
  return states.slice(1).flatMap(({ migration, functions }, index) => {
    const before = states[index]?.functions.get(signature) ?? "";
    const after = functions.get(signature) ?? "";
    return before === after ? [] : [{ migration, before, after }];
  });
}

function countLines(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of text.split("\n").map((raw) => raw.trim())) {
    if (line !== "") counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return counts;
}

/** Lines of an earlier change that the last text no longer has as that change left them. */
export function undoneLines(history: readonly Change[]): string[] {
  const end = countLines(history.at(-1)?.after ?? "");
  const count = (lines: Map<string, number>, line: string): number => lines.get(line) ?? 0;
  return history.slice(0, -1).flatMap(({ migration, before, after }) => {
    const [old, left] = [countLines(before), countLines(after)];
    const added = [...left.keys()].filter(
      (line) => count(left, line) > count(old, line) && count(end, line) < count(left, line),
    );
    const removed = [...old.keys()].filter(
      (line) => count(old, line) > count(left, line) && count(end, line) > count(left, line),
    );
    return [
      ...added.map((line) => `${migration} added, gone at the end: ${line}`),
      ...removed.map((line) => `${migration} removed, back at the end: ${line}`),
    ];
  });
}

/** The first change whose earlier text is the last text again. */
export function returnedBefore(history: readonly Change[]): string | undefined {
  const end = history.at(-1)?.after;
  return history.find(({ before }) => before !== "" && before === end)?.migration;
}

/** The migrations of the base that the checkout changed or lacks, and the ones it adds. */
export function compareMigrations(
  base: Migrations,
  checkout: Migrations,
): { edited: string[]; missing: string[]; added: string[] } {
  const names = [...base.keys()].sort();
  return {
    edited: names.filter((name) => {
      const now = checkout.get(name);
      return now !== undefined && !now.equals(base.get(name) as Buffer);
    }),
    missing: names.filter((name) => !checkout.has(name)),
    added: [...checkout.keys()].filter((name) => !base.has(name)).sort(),
  };
}

function diffBodies(before: string, after: string, dir: string): string {
  const files = [path.join(dir, "before.sql"), path.join(dir, "after.sql")] as const;
  writeFileSync(files[0], `${before}\n`);
  writeFileSync(files[1], `${after}\n`);
  const options = ["--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "-U2"];
  const { status, stdout } = spawnSync("git", ["diff", ...options, "--", ...files], {
    encoding: "utf8",
  });
  // 1 means "they differ", which is the only reason to be here.
  if (status !== 1) throw new Error(`git diff --no-index ended with ${status}`);
  return stdout.slice(stdout.indexOf("@@")).trimEnd();
}

export type Review = {
  base: string;
  baseMigrations: Migrations;
  checkout: Migrations;
  states: readonly FunctionState[];
  /** Functions whose row in the ledger of the base is not what its migrations make. */
  stale: readonly string[];
  diff: (before: string, after: string) => string;
};

const list = (items: readonly string[]): string => items.join(", ") || "none";
const orNone = (lines: readonly string[]): readonly string[] =>
  lines.length > 0 ? lines : ["none"];

/** The report, and one line that sums it up. */
export function renderReview(review: Review): { report: string; summary: string } {
  const { states, checkout } = review;
  const before = states[0]?.functions ?? new Map<string, string>();
  const after = states.at(-1)?.functions ?? before;
  const all = [...new Set(states.flatMap(({ functions }) => [...functions.keys()]))].sort();
  const histories = new Map(all.map((name) => [name, historyOf(name, states)] as const));
  const history = (name: string): Change[] => histories.get(name) ?? [];
  const differing = all.filter((name) => before.get(name) !== after.get(name));
  const groups = {
    changed: differing.filter((name) => before.has(name) && after.has(name)),
    removed: differing.filter((name) => !after.has(name)),
    new: differing.filter((name) => !before.has(name)),
  };
  const several = all.filter((name) => history(name).length > 1);
  const unnamed = all.flatMap((name) =>
    history(name)
      .filter(({ migration }) => {
        const text = checkout.get(migration);
        return (
          text !== undefined && migrationsNaming(name, new Map([[migration, text]])).length < 1
        );
      })
      .map(({ migration }) => `- \`${name}\`: ${migration}`),
  );
  const { edited, missing } = compareMigrations(review.baseMigrations, checkout);
  const undone = several.filter((name) => undoneLines(history(name)).length > 0);
  const summary =
    `${groups.changed.length} changed, ${groups.removed.length} removed, ${groups.new.length} new; ` +
    `${several.length} written by more than one new migration, ${undone.length} of them with undone lines`;

  const severalLines = several.flatMap((name) => {
    const lines = undoneLines(history(name));
    const returned = returnedBefore(history(name));
    return [
      `- \`${name}\`: ${list(history(name).map(({ migration }) => migration))}`,
      ...(returned === undefined
        ? []
        : ["", `  **THE WHOLE FUNCTION IS BACK to what it was before ${returned}**`]),
      ...(lines.length === 0
        ? ["  (no line of an earlier change is undone)"]
        : ["", "  Lines of an earlier change that are undone:", "", "````", ...lines, "````", ""]),
    ];
  });
  const body = (name: string, kind: keyof typeof groups): string => {
    const [old, now] = [before.get(name) ?? "", after.get(name) ?? ""];
    if (kind === "changed") return `\`\`\`\`diff\n${review.diff(old, now)}\n\`\`\`\``;
    return `\`\`\`\`sql\n${kind === "new" ? now : old}\n\`\`\`\``;
  };
  const report = [
    `# Functions: ${review.base} (${review.baseMigrations.size} migrations) -> checkout (${checkout.size} migrations)`,
    "",
    `${summary}.`,
    "",
    `- ${FUNCTIONS_LEDGER} of the base does not match its own migrations for: ${list(review.stale)}`,
    `- migrations of the base that the checkout changed: ${list(edited)}`,
    `- migrations of the base that the checkout lacks: ${list(missing)}`,
    "",
    `## Written by more than one new migration (${several.length})`,
    "",
    "The last text must keep every earlier change.",
    "",
    ...orNone(severalLines),
    "",
    `## Changed by a migration that does not name the function (${unnamed.length})`,
    "",
    ...orNone(unnamed),
    ...(["changed", "removed", "new"] as const).flatMap((kind) => [
      "",
      `## ${kind} (${groups[kind].length})`,
      ...groups[kind].flatMap((name) => [
        "",
        `### \`${name}\``,
        "",
        `By ${list(history(name).map(({ migration }) => migration))}.`,
        "",
        body(name, kind),
      ]),
    ]),
    "",
  ].join("\n");
  return { report, summary };
}

/** Throws unless the URL is a plain one to this machine: pg also takes a host from the query. */
export function requireLocalServer(url: string): URL {
  const parsed = URL.parse(url);
  if (
    parsed === null ||
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) ||
    /[?#]/.test(url)
  ) {
    throw new Error("The review makes databases of its own only on a server on this machine");
  }
  return parsed;
}

type Client = Awaited<ReturnType<typeof connectLockClient>>;

async function withClient<T>(url: string, use: (client: Client) => Promise<T>): Promise<T> {
  const client = await connectLockClient(url, { attempts: 1 });
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

/** The rows of the ledger and the texts behind them, from one transaction. */
async function readTexts(
  client: Client,
): Promise<{ rows: FunctionRows; functions: FunctionTexts }> {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const rows = await readFunctions(client);
  const { rows: found } = await client.query<{
    signature: string;
    definition: string;
    comment: string;
  }>(`
    SELECT p.oid::pg_catalog.regprocedure::text AS signature,
           ${DEFINITION} AS definition,
           COALESCE(pg_catalog.obj_description(p.oid, 'pg_proc'), '-') AS comment
      ${APPLICATION_FUNCTIONS}`);
  await client.query("COMMIT");
  const functions: FunctionTexts = new Map(
    found.map(({ signature, definition, comment }) => {
      const [, owner, rights] = (rows.get(signature) ?? "").split("  ");
      const text = `${definition.trimEnd()}\n-- owner: ${owner}\n-- execute: ${rights}\n-- comment: ${comment}`;
      return [signature, text];
    }),
  );
  return { rows, functions };
}

/** A database of its own on the server, with a directory of the migrations applied to it. */
class ReviewDatabase {
  readonly name = `functions_review_${randomBytes(6).toString("hex")}`;
  readonly #server: URL;
  readonly #dir: string;
  readonly #applied: Migrations = new Map();

  constructor(server: URL, temporary: string) {
    this.#server = server;
    this.#dir = path.join(temporary, this.name);
    mkdirSync(this.#dir);
  }

  get url(): string {
    const url = new URL(this.#server);
    url.pathname = `/${this.name}`;
    return url.href;
  }

  async create(): Promise<void> {
    await withClient(this.#server.href, (client) => client.query(`CREATE DATABASE ${this.name}`));
    const provision = readFileSync("db/main/local/migrator.sql", "utf8");
    await withClient(this.url, (client) => client.query(provision));
  }

  async apply(migrations: Migrations): Promise<{ rows: FunctionRows; functions: FunctionTexts }> {
    for (const [name, content] of migrations) {
      writeFileSync(path.join(this.#dir, name), content);
      this.#applied.set(name, content);
    }
    const url = `${this.url}?sslmode=disable&role=ductus_migrator`;
    const [file, ...args] = dbmateArgs(url, this.#dir) as [string, ...string[]];
    try {
      await run(file, args, { maxBuffer: 64 * 1024 * 1024 });
    } catch (error) {
      // The message of the error itself holds the whole command, with the URL.
      const { stdout = "", stderr = "" } = error as { stdout?: string; stderr?: string };
      const tail = `${stdout}${stderr}`.trim().split("\n").slice(-8).join("\n");
      throw new Error(`dbmate failed at ${[...migrations.keys()].at(-1)}:\n${tail}`);
    }
    return withClient(this.url, async (client) => {
      const { rows } = await client.query<{ version: string }>(
        "SELECT version FROM public.schema_migrations",
      );
      const errors = checkApplied(
        rows.map((row) => row.version),
        this.#applied,
      );
      if (errors.length > 0) throw new Error(errors.join("\n"));
      return readTexts(client);
    });
  }

  async drop(): Promise<void> {
    await withClient(this.#server.href, (client) =>
      client.query(`DROP DATABASE IF EXISTS ${this.name} WITH (FORCE)`),
    );
  }
}

export type ReviewInput = {
  base: string;
  /** The ledger text of the base. */
  ledger: string;
  baseMigrations: Migrations;
  checkout: Migrations;
};

/** Builds the databases, reads the functions after every new migration and drops the databases. */
export async function reviewFunctions(
  url: string,
  { base, ledger, baseMigrations, checkout }: ReviewInput,
): Promise<{ report: string; summary: string; stale: string[] }> {
  const server = requireLocalServer(url);
  const temporary = mkdtempSync(path.join(tmpdir(), "functions-review-"));
  const databases: ReviewDatabase[] = [];
  const create = async (): Promise<ReviewDatabase> => {
    const database = new ReviewDatabase(server, temporary);
    databases.push(database);
    await database.create();
    return database;
  };
  try {
    let database = await create();
    const first = await database.apply(baseMigrations);
    const states: FunctionState[] = [{ migration: base, functions: first.functions }];
    const stale = [...compareFunctions(parseFunctions(ledger).rows, first.rows).keys()];

    const { edited, missing, added } = compareMigrations(baseMigrations, checkout);
    if (edited.length + missing.length > 0) {
      database = await create();
      const shared = new Map([...checkout].filter(([name]) => baseMigrations.has(name)));
      const { functions } = await database.apply(shared);
      states.push({ migration: EDITED, functions });
    }
    for (const migration of added) {
      const content = checkout.get(migration) as Buffer;
      const { functions } = await database.apply(new Map([[migration, content]]));
      states.push({ migration, functions });
    }
    const diff = (before: string, after: string): string => diffBodies(before, after, temporary);
    return { ...renderReview({ base, baseMigrations, checkout, states, stale, diff }), stale };
  } finally {
    for (const database of databases) await database.drop();
    rmSync(temporary, { recursive: true, force: true });
  }
}

const git = (...args: string[]): string =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      base: { type: "string", default: "origin/main" },
      url: { type: "string" },
      out: { type: "string" },
    },
  });
  const sha = git("rev-parse", "--verify", "--end-of-options", `${values.base}^{commit}`).trim();
  const { report, summary, stale } = await reviewFunctions(
    values.url ?? process.env.DATABASE_URL ?? LOCAL_URL,
    {
      base: sha.slice(0, 9),
      ledger: git("show", `${sha}:${FUNCTIONS_LEDGER}`),
      baseMigrations: readBase(sha, DIR),
      checkout: readMigrations(DIR),
    },
  );
  if (values.out === undefined) process.stdout.write(report);
  else writeFileSync(values.out, report);
  console.error(summary);
  if (stale.length === 0) return 0;
  console.error(`${FUNCTIONS_LEDGER} of the base does not match its migrations: ${list(stale)}`);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
