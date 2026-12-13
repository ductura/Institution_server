// SRV-IZVJESCA-USTANOVE-CSV on a real database: the export route
// (institution.reports-export.get) over the three RPCs of migration
// 20261223530000. The administrator of another institution gets 403 for
// everything of hers, a group of four students never leaves the database,
// and every export, also one with no row, leaves a record. Persons of
// fixtures/institution.inc: Iva administrator of fak-a, Vesna teacher, Ana,
// Dora, Boris and Nina (whose teacher role nobody confirmed) students of
// fak-a, Lea administrator of fak-b. All names and numbers are invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer } from "../index.ts";
import { createInstitutionReportsRouteFor } from "./index.ts";

const institution = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
// Session tokens of the fixture: one letter per person, in the order of their ids.
const VESNA = "A";
const IVA = "C";
const LEA = "H";
const HEADER = "week;programme;students;started;writing;submitted";

it("exports only to the own administrator, never a group of four, and records every export", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institution);
    await db.exec("UPDATE identity.user_account SET created_at = now() - interval '400 days'");
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<Row>(text: string, values?: readonly unknown[]) {
              const { rows: found } = await db.query<Row>(text, [...(values ?? [])]);
              return { rows: found, rowCount: found.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
        }
      });
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
      databases: createDatabases(),
      routes: [createInstitutionReportsRouteFor({ withActor })],
    });
    try {
      const get = async (actor: string, search: string) => {
        const got = await fetch(
          `http://127.0.0.1:${server.port}/api/v1/institution/reports/export${search}`,
          { headers: { cookie: `__Host-ductus_session=${actor.repeat(43)}` } },
        );
        const bytes = new Uint8Array(await got.arrayBuffer());
        return { status: got.status, text: new TextDecoder().decode(bytes) };
      };
      const records = async () =>
        (
          await db.query<{ line: string }>(
            `SELECT concat_ws(' ', p.name, e.report, coalesce(e.programme, '-'), e.row_count) AS line
               FROM audit.institution_report_export e JOIN person p ON p.id = e.exported_by
              ORDER BY e.exported_at, e.id`,
          )
        ).rows.map((row) => row.line);

      // fak-a has four students: no row leaves the database, but the export is recorded.
      expect(await get(IVA, "?report=totals&format=csv")).toEqual({
        status: 200,
        text: `${HEADER}\r\n`,
      });
      expect(await get(IVA, "?report=activity&format=csv")).toEqual({
        status: 200,
        text: `${HEADER}\r\n`,
      });
      expect(await records()).toEqual(["iva totals - 0", "iva activity - 0"]);

      // The other institution's administrator and a teacher get 403 and leave no record.
      expect((await get(VESNA, "?report=totals&format=csv")).status).toBe(403);
      expect((await get(LEA, "?report=totals&format=csv")).status).toBe(200);
      expect(await records()).toEqual(["iva totals - 0", "iva activity - 0", "lea totals - 0"]);

      // A fifth student of fak-a: the group of five appears for Iva, never for Lea.
      await db.exec(`INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject,
                                                        hr_edu_person_unique_id, created_at)
        VALUES ('00000000-0000-4000-8000-000000000111', '00000000-0000-4000-8000-00000000000a',
                'https://issuer.test', 'sub-ema', 'ema@fak-a.example', now() - interval '400 days')`);
      await db.exec(`INSERT INTO identity.student_affiliation (user_id, institution_id)
        VALUES ('00000000-0000-4000-8000-000000000111', '00000000-0000-4000-8000-00000000000a')`);
      expect(await get(IVA, "?report=totals&programme=unknown&format=csv")).toEqual({
        status: 200,
        text: `${HEADER}\r\nall;unknown;5;0;0;0\r\n`,
      });
      expect(await get(LEA, "?report=totals&format=csv")).toEqual({
        status: 200,
        text: `${HEADER}\r\n`,
      });

      // A refused filter reads and records nothing.
      expect((await get(IVA, "?report=totals&week=2999-W01&format=csv")).status).toBe(422);
      expect(await records()).toEqual([
        "iva totals - 0",
        "iva activity - 0",
        "lea totals - 0",
        "iva totals unknown 1",
        "lea totals - 0",
      ]);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
