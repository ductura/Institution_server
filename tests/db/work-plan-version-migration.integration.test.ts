import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// SRV-PLAN-VERZIJA (DAN-622): the migration that versions the plan of a work
// runs over plans that already exist. pgTAP sees only the finished schema; here
// a database of its own is migrated up to the one before, given work_plan rows
// from before the migration, and then the up section runs in one transaction,
// as dbmate runs it. Every existing plan gets version 1 with nothing cleared,
// of the same owner, and its content and updated_at stay exactly as they were;
// then every plan row has its version row. The down section drops the versions
// and leaves the plans as they were. Rows are written as the compose superuser;
// every identifier is random and every text invented.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const LOOPBACK_ONLY = "The migration test runs only against a loopback database.";
requireLoopbackDatabaseUrl(ADMIN_URL, LOOPBACK_ONLY);
const MIGRATIONS = fileURLToPath(new URL("../../db/main/migrations/", import.meta.url));
const TARGET = "20261221240000_work_plan_version.sql";

function section(file: string, which: "up" | "down") {
  const text = readFileSync(`${MIGRATIONS}${file}`, "utf8");
  const up = text.indexOf("-- migrate:up");
  const down = text.indexOf("-- migrate:down");
  if (up < 0 || down < 0) throw new Error(`${file} is not a dbmate migration`);
  return which === "up" ? text.slice(0, down) : text.slice(down);
}

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
const name = `ductus_planver_${randomBytes(6).toString("hex")}`;
const clients: pg.Client[] = [];

// The superuser reads and writes the rows; the migrator connects with the role
// as a connection option, as dbmate does, so the RESET ROLE of a migration
// returns to it.
async function connect(options?: string): Promise<pg.Client> {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: url.href, options });
  await client.connect();
  clients.push(client);
  return client;
}

// Runs one section in one transaction, as dbmate runs it.
async function run(client: pg.Client, sql: string) {
  await client.query("BEGIN");
  try {
    await client.query(sql);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

afterAll(async () => {
  for (const client of clients) await client.end();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
});

type Plan = {
  institution_id: string;
  document_id: string;
  ownerId: string;
  question: string | null;
  purposes: unknown;
  terms: unknown;
  updated_at: Date;
};

describe("the work plan version migration over plans from before it", () => {
  it("makes every plan version 1 with nothing cleared, touches no plan, and its down section leaves them", async () => {
    await admin.query(`CREATE DATABASE ${name} OWNER ductus_migrator`);
    const migrator = await connect("-c role=ductus_migrator");
    const db = await connect();
    const earlier = readdirSync(MIGRATIONS)
      .filter((file) => file.endsWith(".sql") && file < TARGET)
      .sort();
    for (const file of earlier) await run(migrator, section(file, "up"));

    const first = randomUUID();
    const second = randomUUID();
    const ana = randomUUID();
    const tomo = randomUUID();
    await db.query("BEGIN");
    await db.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $3), ($2, $4)", [
      first,
      second,
      `it-${first.slice(0, 8)}`,
      `it-${second.slice(0, 8)}`,
    ]);
    await db.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, 'https://issuer.test', 'sub-ana', 'ana@izmisljeno.example'),
              ($3, $4, 'https://issuer.test', 'sub-tomo', 'tomo@izmisljeno.example')`,
      [ana, first, tomo, second],
    );
    await db.query(
      `INSERT INTO collaboration.work_plan (institution_id, document_id, owner_id, question, purposes, terms, updated_at)
       VALUES ($1, 'doc-ana-1', $2, 'Izmisljeno pitanje?', '[{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "purpose": "Izmisljena svrha."}]', '[]',
               now() - interval '40 days'),
              ($1, 'doc-ana-2', $2, NULL, '[]', '[{"term": "Pojam", "definition": "Izmisljena definicija.", "kind": "term"}]',
               now() - interval '3 days'),
              ($3, 'doc-ana-1', $4, 'Pitanje druge ustanove?', '[]', '[]', now() - interval '1 day')`,
      [first, ana, second, tomo],
    );
    await db.query("COMMIT");
    const read = async () =>
      (
        await db.query<Plan>(
          `SELECT institution_id::text, document_id, owner_id::text AS "ownerId", question, purposes, terms, updated_at
             FROM collaboration.work_plan ORDER BY institution_id, document_id`,
        )
      ).rows;
    const before = await read();
    expect(before).toHaveLength(3);

    await run(migrator, section(TARGET, "up"));

    const versions = (
      await db.query<{
        institution_id: string;
        document_id: string;
        ownerId: string;
        stateVersion: string;
        lastClearedVersion: string;
      }>(
        `SELECT institution_id::text, document_id, owner_id::text AS "ownerId", state_version::text AS "stateVersion",
                last_cleared_version::text AS "lastClearedVersion"
           FROM collaboration.work_plan_version ORDER BY institution_id, document_id`,
      )
    ).rows;
    expect(versions).toStrictEqual(
      before.map(({ institution_id, document_id, ownerId }) => ({
        institution_id,
        document_id,
        ownerId,
        stateVersion: "1",
        lastClearedVersion: "0",
      })),
    );
    // The plans themselves, their content and their time, are not touched.
    expect(await read()).toStrictEqual(before);
    // From now on a plan row cannot be without its version row.
    await expect(
      db.query(
        `INSERT INTO collaboration.work_plan (institution_id, document_id, owner_id, question)
         VALUES ($1, 'doc-ana-3', $2, 'Bez verzije?')`,
        [first, ana],
      ),
    ).rejects.toMatchObject({ code: "23503" });

    await run(migrator, section(TARGET, "down"));
    const left = await db.query<{ versions: string | null; conditional: boolean }>(
      `SELECT to_regclass('collaboration.work_plan_version')::text AS versions,
              EXISTS (SELECT 1 FROM pg_proc WHERE proname IN ('put_work_plan_v', 'write_work_plan')) AS conditional`,
    );
    expect(left.rows[0]).toStrictEqual({ versions: null, conditional: false });
    expect(await read()).toStrictEqual(before);
  });
});
