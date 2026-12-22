// LEKTA-SAVJETI-POPIS-SRV on the real database: the advice the faculty switched
// off is left out for an assignment created under that version of its rules,
// and only there. Every person, institution and rule is that of the shared
// pgTAP fixture.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import {
  createInstitutionConfigStore,
  readTextCheckConfig,
  type WithActor,
} from "../../database/index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const IVA = "C".repeat(43); // administrator of fak-a
const ANA = "D".repeat(43); // student of fak-a

it("leaves out the switched off advice for assignments created under that version", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(sql: string, args?: readonly unknown[]) {
            const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const workspace = () =>
      withActor(ANA, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          "SELECT assignment_id AS id FROM app.student_workspace()",
        );
        return rows.map((row) => row.id);
      });
    const older = (await workspace())[0]!;

    const published = await createInstitutionConfigStore(withActor).publish(IVA, 0, {
      citationStyle: "fpzg",
      workLanguages: ["hr"],
      defaultWorkLanguage: "hr",
      disabledTextChecks: ["numcons"],
    });
    expect(published).toEqual({ status: "ok", version: 1 });

    const newer = "00000000-0000-4000-8000-0000000000c1";
    await db.query(
      `INSERT INTO institution.assignment
         SELECT (jsonb_populate_record(a, jsonb_build_object('id', $2::text))).*
           FROM institution.assignment a WHERE a.id = $1::uuid`,
      [older, newer],
    );
    await db.query(
      `INSERT INTO institution.assignment_version
         SELECT (jsonb_populate_record(v, jsonb_build_object('assignment_id', $2::text))).*
           FROM institution.assignment_version v WHERE v.assignment_id = $1::uuid`,
      [older, newer],
    );
    expect(await workspace()).toContain(newer);

    const ids = async (assignment: string) =>
      (await readTextCheckConfig(withActor, ANA, assignment))?.enabledCheckIds;
    expect(await ids(newer)).toContain("lang");
    expect(await ids(newer)).not.toContain("numcons");
    expect(await ids(older)).toContain("numcons");
  } finally {
    await db.close();
  }
});
