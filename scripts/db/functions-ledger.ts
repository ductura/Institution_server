// ARH-S7: db/main/functions.sum holds one row for every function of the main
// database after all migrations: signature, SHA-256 of pg_get_functiondef,
// owner and EXECUTE rights. Two branches that replace the same function in two
// different migrations change different files, so git merges them silently and
// the later migration puts the older body back. With this ledger both branches
// change the same row, and git reports a conflict. CI compares the ledger with
// the migrated database, which also catches a branch whose migration restores
// the body the other branch replaced (git then sees a change on one side only).
//
//   node scripts/db/functions-ledger.ts [--url <url>]          check the ledger
//   node scripts/db/functions-ledger.ts --write [--url <url>]  rewrite it
//
// The URL is --url, DATABASE_URL or the local stack, a database that holds
// exactly the migrations of the checkout. Migration text is not enough: some
// migrations rewrite functions dynamically, from their definitions.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { connectLockClient } from "../../server/database/index.ts";

import { DIR, readMigrations, versionOf } from "./migrations-ledger.ts";

export const FUNCTIONS_LEDGER = "db/main/functions.sum";
export const LOCAL_URL = "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const ROW = /^(\S.*?) {2}([0-9a-f]{64} {2}\S+ {2}\S+)$/;
const MARKER = /^(<{7}|\|{7}|={7}|>{7})( |$)/;
const HEADER = `# Written by \`pnpm db:functions\`: <signature>  <sha256 of the definition>  <owner>  <EXECUTE rights>
# A conflict here means that two branches changed the same function. Compare the two
# bodies first; regenerating this file alone hides a lost change (scripts/db/README.md).
`;

/** signature -> "<sha256>  <owner>  <rights>" */
export type FunctionRows = Map<string, string>;

// The definition of p, and the functions that the ledger covers.
export const DEFINITION = `
           CASE WHEN p.prokind = 'a'
             THEN pg_catalog.jsonb_build_object(
               'result', p.prorettype::pg_catalog.regtype::text,
               'aggregate', pg_catalog.to_jsonb(a) - 'aggfnoid')::text
             ELSE pg_catalog.pg_get_functiondef(p.oid)
           END`;
export const APPLICATION_FUNCTIONS = `
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    LEFT JOIN pg_catalog.pg_aggregate AS a ON a.aggfnoid = p.oid
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND n.nspname NOT LIKE 'pg\\_temp\\_%'
     AND NOT EXISTS (
       SELECT FROM pg_catalog.pg_depend AS d
        WHERE d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass
          AND d.objid = p.oid
          AND d.deptype = 'e')`;

// The definition depends on search_path (it qualifies types that are not on
// it), so readFunctions empties it. The rights are read through acldefault, so
// an untouched function and one with the same rights granted by hand are equal,
// and are sorted by name, because the order in proacl follows the history.
// Functions of extensions belong to the extension's version, not to us.
const FUNCTIONS_SQL = `
  SELECT p.oid::pg_catalog.regprocedure::text AS signature,
         pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           ${DEFINITION}, 'UTF8')), 'hex') AS digest,
         pg_catalog.quote_ident(pg_catalog.pg_get_userbyid(p.proowner)) AS owner,
         COALESCE((
           SELECT pg_catalog.string_agg(entry.name, ',' ORDER BY entry.name COLLATE "C")
             FROM (
               SELECT DISTINCT
                      CASE WHEN acl.grantee = 0 THEN 'PUBLIC'
                        ELSE pg_catalog.quote_ident(pg_catalog.pg_get_userbyid(acl.grantee))
                      END || CASE WHEN acl.is_grantable THEN '*' ELSE '' END AS name
                 FROM pg_catalog.aclexplode(
                   COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
             ) AS entry
         ), '-') AS rights
  ${APPLICATION_FUNCTIONS}`;

type Queryable = Pick<Awaited<ReturnType<typeof connectLockClient>>, "query">;

/** The rows of the database; leaves search_path empty for the current transaction. */
export async function readFunctions(client: Queryable): Promise<FunctionRows> {
  await client.query("SELECT pg_catalog.set_config('search_path', '', true)");
  const { rows } = await client.query<{
    signature: string;
    digest: string;
    owner: string;
    rights: string;
  }>(FUNCTIONS_SQL);
  return new Map(
    rows.map((row) => [row.signature, `${row.digest}  ${row.owner}  ${row.rights}`] as const),
  );
}

/**
 * One row per function, sorted by signature. The empty line after each row
 * keeps changes of two neighbouring functions apart: git joins changes of
 * adjacent lines into a conflict even when they are different functions.
 */
export function renderFunctions(functions: FunctionRows): string {
  const rows = [...functions.keys()]
    .sort()
    .map((signature) => `\n${signature}  ${functions.get(signature)}\n`);
  return HEADER + rows.join("");
}

/** The rows of the ledger text, and errors for lines that are not rows. */
export function parseFunctions(text: string): { rows: FunctionRows; errors: string[] } {
  const rows: FunctionRows = new Map();
  const errors: string[] = [];
  text.split("\n").forEach((line, index) => {
    if (line === "" || line.startsWith("#")) return;
    const [, signature = "", rest = ""] = ROW.exec(line) ?? [];
    if (signature === "") {
      errors.push(
        `${FUNCTIONS_LEDGER} line ${index + 1} is not "<signature>  <sha256>  <owner>  <rights>"`,
      );
    } else if (rows.has(signature)) {
      errors.push(`${signature} is listed twice in ${FUNCTIONS_LEDGER}`);
    } else rows.set(signature, rest);
  });
  return { rows, errors };
}

/** Whether the text holds git conflict markers, and the functions both sides list differently. */
export function readConflict(text: string): { open: boolean; both: string[] } {
  const ours: FunctionRows = new Map();
  const theirs: FunctionRows = new Map();
  let side: FunctionRows | null = null;
  let open = false;
  for (const line of text.split("\n")) {
    const marker = MARKER.exec(line)?.[1]?.[0];
    if (marker !== undefined) {
      open = true;
      side = marker === "<" ? ours : marker === "=" ? theirs : null;
      continue;
    }
    const row = ROW.exec(line);
    if (row) side?.set(row[1] as string, row[2] as string);
  }
  const both = [...ours.keys()].filter(
    (signature) => theirs.has(signature) && theirs.get(signature) !== ours.get(signature),
  );
  return { open, both: both.sort() };
}

/** What differs between the ledger and the database, by signature. */
export function compareFunctions(
  listed: FunctionRows,
  database: FunctionRows,
): Map<string, string> {
  const differences = new Map<string, string>();
  for (const signature of [...new Set([...listed.keys(), ...database.keys()])].sort()) {
    const before = listed.get(signature)?.split("  ");
    const after = database.get(signature)?.split("  ");
    if (before === undefined) differences.set(signature, "not in the ledger");
    else if (after === undefined) differences.set(signature, "not in the database");
    else {
      const changed = ["definition", "owner", "rights"].filter(
        (_, index) => before[index] !== after[index],
      );
      if (changed.length > 0) differences.set(signature, `changed: ${changed.join(", ")}`);
    }
  }
  return differences;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The last migrations that name the function: where to look for the two bodies. */
export function migrationsNaming(
  signature: string,
  migrations: Map<string, Buffer>,
  last = 3,
): string[] {
  const name = signature.slice(0, signature.indexOf("(")).split(".").at(-1) as string;
  const word = new RegExp(`(?<![\\w$])${escaped(name.replaceAll('"', ""))}(?![\\w$])`);
  return [...migrations.keys()]
    .sort()
    .filter((file) => word.test((migrations.get(file) as Buffer).toString("utf8")))
    .slice(-last);
}

const COMPARE_BODIES = `Compare the bodies before you touch ${FUNCTIONS_LEDGER}: the last migration that replaces a
function must keep every earlier change of it, also the ones another branch has just added
(psql: \\sf <function>; the migrations named above hold the versions). When a body lost a
change, correct your migration if it is not in main yet, or add a new one. Only when the
bodies are right, run pnpm db:functions; regenerating the file without the comparison
hides exactly the loss it is there to show.`;

const describeDifferences = (
  differences: Map<string, string>,
  migrations: Map<string, Buffer>,
): string[] =>
  [...differences].map(([signature, difference]) => {
    const named = migrationsNaming(signature, migrations);
    return `${signature}: ${difference}${named.length > 0 ? `; named in ${named.join(", ")}` : ""}`;
  });

/** Errors of a ledger with an open merge conflict; none without markers. */
export function checkConflict(text: string, migrations: Map<string, Buffer>): string[] {
  const { open, both } = readConflict(text);
  if (!open) return [];
  return [
    `${FUNCTIONS_LEDGER} has an open merge conflict`,
    ...describeDifferences(
      new Map(both.map((name) => [name, "changed on both sides"])),
      migrations,
    ),
    COMPARE_BODIES,
    `Then keep either side of the conflict and run pnpm db:functions on the merged migrations.`,
  ];
}

/** Errors between the ledger text (null: no file) and the functions of the database. */
export function checkFunctions(
  text: string | null,
  database: FunctionRows,
  migrations: Map<string, Buffer>,
): string[] {
  if (text === null) return [`${FUNCTIONS_LEDGER} is missing; run pnpm db:functions`];
  const conflict = checkConflict(text, migrations);
  if (conflict.length > 0) return conflict;
  const { rows, errors } = parseFunctions(text);
  const differences = compareFunctions(rows, database);
  if (differences.size > 0) {
    errors.push(...describeDifferences(differences, migrations), COMPARE_BODIES);
  } else if (errors.length === 0 && text !== renderFunctions(database)) {
    errors.push(`${FUNCTIONS_LEDGER} is not written as pnpm db:functions writes it`);
  }
  return errors;
}

/** Errors for a database that does not hold exactly the migrations of the checkout. */
export function checkApplied(
  applied: readonly string[],
  migrations: Map<string, Buffer>,
): string[] {
  const files = new Set([...migrations.keys()].map((name) => versionOf(name)));
  const versions = new Set(applied);
  return [
    ...[...files]
      .filter((version) => version !== undefined && !versions.has(version))
      .map((version) => `migration ${version} is not applied to the database`),
    ...applied
      .filter((version) => !files.has(version))
      .map((version) => `the database has migration ${version}, which is not in ${DIR}`),
  ];
}

function readLedger(): string | null {
  try {
    return readFileSync(FUNCTIONS_LEDGER, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return null;
  }
}

async function readDatabase(url: string): Promise<{ applied: string[]; functions: FunctionRows }> {
  const client = await connectLockClient(url, { attempts: 1 });
  try {
    await client.query("BEGIN READ ONLY");
    const { rows } = await client.query<{ version: string }>(
      "SELECT version FROM public.schema_migrations ORDER BY version",
    );
    const functions = await readFunctions(client);
    await client.query("COMMIT");
    return { applied: rows.map((row) => row.version), functions };
  } finally {
    await client.end();
  }
}

async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: { write: { type: "boolean", default: false }, url: { type: "string" } },
  });
  const migrations = readMigrations(DIR);
  const text = readLedger();
  // Before the database: an open conflict is the case where only a person can
  // tell which body is right, so --write does not write over it either.
  const conflict = text === null ? [] : checkConflict(text, migrations);
  if (conflict.length > 0) {
    for (const error of conflict) console.error(error);
    return 1;
  }
  const { applied, functions } = await readDatabase(
    values.url ?? process.env.DATABASE_URL ?? LOCAL_URL,
  );
  const stale = checkApplied(applied, migrations);
  if (stale.length > 0) {
    for (const error of stale) console.error(error);
    console.error(`${FUNCTIONS_LEDGER} is compared only with all migrations of the checkout`);
    return 1;
  }
  if (!values.write) {
    const errors = checkFunctions(text, functions, migrations);
    for (const error of errors) console.error(error);
    if (errors.length > 0) return 1;
    console.log(`${FUNCTIONS_LEDGER}: ${functions.size} functions match`);
    return 0;
  }
  writeFileSync(FUNCTIONS_LEDGER, renderFunctions(functions));
  console.log(`${FUNCTIONS_LEDGER}: ${functions.size} functions`);
  if (text === null) return 0;
  const differences = compareFunctions(parseFunctions(text).rows, functions);
  for (const line of describeDifferences(differences, migrations)) console.log(`  ${line}`);
  if (differences.size > 0) {
    console.log("Every function above must be one that this branch means to change.");
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
