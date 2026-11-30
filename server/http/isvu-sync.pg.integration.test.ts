// SRV-DS-ISVU-SINK on real PostgreSQL: GET /api/v1/me/isvu-sync answers each
// person from app.my_isvu_sync() with their own last ISVU sync, or that ISVU
// recognised them in no course. Personas of db/main/tests/fixtures/
// institution.inc; every person, course and time is invented.
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestDatabase } from "../../test-support/database/index.ts";
import type { WithActor } from "../database/index.ts";

import { createDatabases } from "./databases.ts";
import { createIsvuSyncRouteFor } from "./isvu-sync.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";

const institution = readFileSync(
  new URL("../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);

type Db = Awaited<ReturnType<typeof createTestDatabase>>;
let db: Db;
let running: Running;
let base: string;
const tokens = new Map<string, string>();

const get = async (who: string, headers: Record<string, string> = {}) => {
  const token = tokens.get(who);
  const response = await fetch(base, {
    headers:
      token === undefined ? headers : { cookie: `__Host-ductus_session=${token}`, ...headers },
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

/** A confirmed import of p_course by the administrator of its institution. */
async function importConfirmed(course: string, source: string, at: string): Promise<void> {
  await db.query(
    `INSERT INTO institution.roster_import (institution_id, course_id, source, created_by, created_at,
                                            expires_at, row_count, new_count, confirmed_by, confirmed_at,
                                            enrolled_count, already_count, skipped_count)
     SELECT c.institution_id, c.id, $2, a.id, $3::timestamptz - interval '1 minute',
            $3::timestamptz + interval '29 minutes', 0, 0, a.id, $3::timestamptz, 0, 0, 0
       FROM institution.course c
       JOIN person a ON a.institution_id = c.institution_id AND a.name IN ('iva', 'lea')
      WHERE c.id = pg_temp.id($1)`,
    [course, source, at],
  );
}

beforeAll(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  const { rows } = await db.query<{ name: string; token: string }>("SELECT name, token FROM tok");
  for (const { name, token } of rows) if (token !== "") tokens.set(name, token);
  const withActor: WithActor = async (token, run) => {
    await db.query("SELECT set_config('app.session_token', $1, true)", [token ?? ""]);
    await db.exec("SET LOCAL ROLE ductus_app");
    try {
      return await run({
        async query<Row>(text: string, values?: readonly unknown[]) {
          const result = await db.query<Row>(text, [...(values ?? [])]);
          return { rows: result.rows, rowCount: result.rows.length };
        },
      });
    } finally {
      await db.exec("RESET ROLE");
    }
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [createIsvuSyncRouteFor({ withActor })],
  });
  base = `http://127.0.0.1:${running.port}/api/v1/me/isvu-sync`;
});

afterAll(async () => {
  await running?.close();
  await db?.close();
});

describe("ISVU sync over the roster imports", () => {
  it("without an ISVU import nobody is synced and nobody is unrecognised", async () => {
    await importConfirmed("k1", "merlin", "2026-11-18T08:00:00.000Z");
    for (const who of ["ana", "boris", "iva"]) {
      expect(await get(who)).toEqual({
        status: 200,
        body: { syncedAt: null, unrecognized: false },
      });
    }
  });

  it("a member reads the latest confirmed ISVU import of her course; a student in no course is unrecognised", async () => {
    await importConfirmed("k1", "isvu", "2026-11-20T08:00:00.000Z");
    await importConfirmed("k1", "isvu", "2026-11-21T09:30:00.000Z");
    expect(await get("ana")).toEqual({
      status: 200,
      body: { syncedAt: "2026-11-21T09:30:00.000Z", unrecognized: false },
    });
    expect(await get("boris")).toEqual({
      status: 200,
      body: { syncedAt: null, unrecognized: true },
    });
    // The administrator in no course is not unrecognised.
    expect((await get("iva")).body).toEqual({ syncedAt: null, unrecognized: false });
    // Another institution's import counts for nothing in fak-b.
    expect((await get("tomo")).body).toEqual({ syncedAt: null, unrecognized: false });
  });

  it("without a session the answer is 401, and a cross-site read is 403", async () => {
    expect((await get("nobody-signed-in")).status).toBe(401);
    expect((await get("ana", { "sec-fetch-site": "cross-site" })).status).toBe(403);
  });
});
