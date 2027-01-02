// OC-53-SRV: teacher.courses.get over the real database: each assignment comes
// with the AI rule of its current version and its level, and only the teacher
// of the course reads it. Only the invented people and assignments of
// db/main/tests are used.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../test-support/database/index.ts";
import { createTeacherCoursesReader } from "./teacher-reads.ts";
import type { WithActor } from "./with-actor.ts";

const institution = readFileSync(
  new URL("../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);

let db: TestDatabase;

// Fixture writes and reads share the rollback-only test transaction.
const withActor: WithActor = async (token, run) => {
  await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
  await db.exec("SET LOCAL ROLE ductus_app");
  try {
    return await run({
      async query<Row>(text: string, values?: readonly unknown[]) {
        const { rows } = await db.query<Row>(text, [...(values ?? [])]);
        return { rows, rowCount: rows.length };
      },
    });
  } finally {
    await db.exec("RESET ROLE");
  }
};

beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
});
afterEach(() => db.close());

async function read(person: string) {
  const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
    person,
  ]);
  return createTeacherCoursesReader(withActor)(rows[0]!.token);
}

/** The level of K1 and the rule and level of its assignment, as the teacher reads them. */
async function levels() {
  const got = await read("vesna");
  if (!got.ok) throw new Error(got.reason);
  return got.courses.map((c) => [
    c.aiLevelKey,
    c.assignments.map((a) => [a.currentVersion, a.aiPolicy, a.aiLevelKey]),
  ]);
}

describe("the AI level of an assignment", () => {
  it("is the course's level for the same rule and the template level for a narrower one", async () => {
    expect(await levels()).toEqual([
      ["partially_allowed", [[2, "partially_allowed", "partially_allowed"]]],
    ]);

    // The institution's own level on the course names the assignment with the same rule too.
    await db.exec(`
      INSERT INTO institution.ai_level (institution_id, key, sort_order, name_hr, name_en, description_hr,
        description_en, ai_policy, purpose_catalog_version, lekta_allowed, ai_text_with_declaration,
        declaration_required, template, created_by)
      VALUES (pg_temp.id('fak_a'), 'jezik-uz-izjavu', 1, 'Jezik uz izjavu', 'Language with a declaration',
              'Izmišljen opis.', 'An invented description.', 'partially_allowed', 2, true, false, true,
              false, pg_temp.id('iva'));
      UPDATE institution.course SET ai_level_key = 'jezik-uz-izjavu' WHERE id = pg_temp.id('k1');
    `);
    expect(await levels()).toEqual([
      ["jezik-uz-izjavu", [[2, "partially_allowed", "jezik-uz-izjavu"]]],
    ]);

    // A third version that narrows the rule.
    await db.exec(`
      INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type,
        opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
      VALUES (pg_temp.id('z1'), 3, 'Z1', 'Upute za izmišljeni zadatak.', 'essay', now(),
              now() + interval '30 days', 'prohibited', '{}', 'extended', true, pg_temp.id('vesna'));
      UPDATE institution.assignment SET current_version = 3 WHERE id = pg_temp.id('z1');
    `);
    expect(await levels()).toEqual([["jezik-uz-izjavu", [[3, "prohibited", "prohibited"]]]]);
  });

  it.each(["ana", "iva", "nina"])("%s reads no course as a teacher", async (person) => {
    expect(await read(person)).toEqual({ ok: false, reason: "not_found" });
  });
});
