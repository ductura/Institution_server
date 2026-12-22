// ARH-S7: what scripts/db/functions-ledger.ts reads from a real database. The
// functions are made in a transaction that is always rolled back. The committed
// ledger is compared with the whole database by its own CI step.
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";

import { compareFunctions, type FunctionRows, readFunctions } from "../../scripts/db/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

const client = new pg.Client({
  connectionString: requireLoopbackDatabaseUrl(
    process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
    "functions-ledger.integration.test.ts",
  ),
});
const PROBE = "functions_ledger_probe.probe(integer)";
let before: FunctionRows;

beforeAll(() => client.connect());
afterAll(() => client.end());
beforeEach(async () => {
  await client.query("BEGIN");
  await client.query(`
    CREATE SCHEMA functions_ledger_probe;
    CREATE FUNCTION functions_ledger_probe.probe(value integer) RETURNS integer
      LANGUAGE sql AS 'SELECT value';
    CREATE AGGREGATE functions_ledger_probe.total(integer) (SFUNC = int4pl, STYPE = integer)`);
  before = await readFunctions(client);
});
afterEach(() => client.query("ROLLBACK"));

const changed = async (sql: string): Promise<[string, string][]> => {
  await client.query(sql);
  return [...compareFunctions(before, await readFunctions(client))];
};

it("lists the functions of the application and none of PostgreSQL or an extension", () => {
  const signatures = [...before.keys()];
  expect(signatures).toContain(PROBE);
  expect(signatures).toContain("functions_ledger_probe.total(integer)");
  expect(signatures.filter((name) => name.startsWith("app.")).length).toBeGreaterThan(100);
  expect(signatures.filter((name) => /^(pg_catalog|information_schema)\./.test(name))).toEqual([]);
  expect(before.get(PROBE)).toMatch(/^[0-9a-f]{64} {2}\S+ {2}PUBLIC,\S+$/);
});

it("shows a changed body, a changed setting and a changed aggregate", async () => {
  expect(
    await changed(`CREATE OR REPLACE FUNCTION functions_ledger_probe.probe(value integer)
      RETURNS integer LANGUAGE sql AS 'SELECT value + 1'`),
  ).toEqual([[PROBE, "changed: definition"]]);
  before = await readFunctions(client);
  expect(
    await changed("ALTER FUNCTION functions_ledger_probe.probe(integer) SECURITY DEFINER"),
  ).toEqual([[PROBE, "changed: definition"]]);
  before = await readFunctions(client);
  expect(
    await changed(`CREATE OR REPLACE AGGREGATE functions_ledger_probe.total(integer)
      (SFUNC = int4pl, STYPE = integer, INITCOND = '1')`),
  ).toEqual([["functions_ledger_probe.total(integer)", "changed: definition"]]);
});

it("shows changed rights and a changed owner, but not rights that end up the same", async () => {
  expect(
    await changed("REVOKE EXECUTE ON FUNCTION functions_ledger_probe.probe(integer) FROM PUBLIC"),
  ).toEqual([[PROBE, "changed: rights"]]);
  expect(
    await changed("GRANT EXECUTE ON FUNCTION functions_ledger_probe.probe(integer) TO PUBLIC"),
  ).toEqual([]);
  expect(
    await changed("ALTER FUNCTION functions_ledger_probe.probe(integer) OWNER TO ductus_migrator"),
  ).toEqual([[PROBE, "changed: owner, rights"]]);
});

it("reads the same definition whatever the search path of the session is", async () => {
  await client.query("SET LOCAL search_path TO functions_ledger_probe, app, public");
  expect([...compareFunctions(before, await readFunctions(client))]).toEqual([]);
});
