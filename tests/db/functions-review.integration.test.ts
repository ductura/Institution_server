// ARH-S7: scripts/db/functions-review.ts on a real server, with small migrations
// of its own. The databases it makes are gone afterwards, also after a failure.
import pg from "pg";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

import { readFunctions, renderFunctions, reviewFunctions } from "../../scripts/db/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

const url = requireLoopbackDatabaseUrl(
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
  "functions-review.integration.test.ts",
);
const client = new pg.Client({ connectionString: url });
const EMPTY_LEDGER = renderFunctions(new Map());
const PROBE = "review_probe.probe()";
const FIRST = "20260102000000_first.sql";
const SECOND = "20260103000000_second.sql";

const migration = (up: string): Buffer =>
  Buffer.from(`-- migrate:up\n${up};\n\n-- migrate:down\nSELECT 1;\n`);
const probe = (body: string): string =>
  `CREATE OR REPLACE FUNCTION review_probe.probe() RETURNS integer LANGUAGE sql AS '${body}'`;
const base = new Map([
  ["20260101000000_base.sql", migration(`CREATE SCHEMA review_probe;\n${probe("SELECT 1")}`)],
]);
const reviewOf = (checkout: Map<string, Buffer>): ReturnType<typeof reviewFunctions> =>
  reviewFunctions(url, { base: "base", ledger: EMPTY_LEDGER, baseMigrations: base, checkout });

const databases = async (): Promise<string[]> => {
  const { rows } = await client.query<{ datname: string }>(
    "SELECT datname FROM pg_database WHERE datname LIKE 'functions\\_review\\_%' ORDER BY 1",
  );
  return rows.map(({ datname }) => datname);
};
let left: string[];
beforeAll(async () => {
  await client.connect();
  left = await databases();
});
afterEach(async () => expect(await databases()).toEqual(left));
afterAll(() => client.end());

it("shows an old body that a later migration puts back, and leaves the named database alone", async () => {
  const before = renderFunctions(await readFunctions(client));
  const { report, summary, stale } = await reviewOf(
    new Map([
      ...base,
      [FIRST, migration(probe("SELECT 2"))],
      [SECOND, migration(probe("SELECT 1"))],
    ]),
  );
  expect(summary).toContain("0 changed, 0 removed, 0 new; 1 written by more than one");
  expect(report).toContain(`- \`${PROBE}\`: ${FIRST}, ${SECOND}`);
  expect(report).toContain(`THE WHOLE FUNCTION IS BACK to what it was before ${FIRST}`);
  // The ledger of the base is empty here, so its only function is stale.
  expect(stale).toEqual([PROBE]);
  expect(renderFunctions(await readFunctions(client))).toBe(before);
});

it("shows changed rights and the comment, and the diff of a changed body", async () => {
  const { report } = await reviewOf(
    new Map([
      ...base,
      [FIRST, migration(probe("SELECT 2"))],
      [
        SECOND,
        migration(`REVOKE EXECUTE ON FUNCTION ${PROBE} FROM PUBLIC;
          COMMENT ON FUNCTION ${PROBE} IS 'reviewed'`),
      ],
    ]),
  );
  expect(report).toMatch(/^-AS \$function\$SELECT 1\$function\$$/m);
  expect(report).toMatch(/^\+AS \$function\$SELECT 2\$function\$$/m);
  expect(report).toMatch(/^--- execute: PUBLIC,/m);
  expect(report).toMatch(/^\+-- comment: reviewed$/m);
});

it("builds the base again when the checkout changed one of its migrations", async () => {
  const { report, summary } = await reviewOf(
    new Map([
      ["20260101000000_base.sql", migration(`CREATE SCHEMA review_probe;\n${probe("SELECT 3")}`)],
    ]),
  );
  expect(summary).toContain("1 changed, 0 removed, 0 new");
  expect(report).toContain("By a changed migration of the base.");
});

it("names the migration that fails, without the password", async () => {
  const failed = reviewOf(new Map([...base, [FIRST, migration("SELECT missing_function()")]]));
  await expect(failed).rejects.toThrow(`dbmate failed at ${FIRST}`);
  await expect(failed).rejects.not.toThrow(new URL(url).password);
});
