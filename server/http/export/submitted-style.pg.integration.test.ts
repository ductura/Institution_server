// LEKTA-IZVOZ-STIL (DAN-1678; attack plan Ductus#2090, condition 1, scenarios 11 to 16): over the
// real database, the citation style of an export is the one of the submission the export follows,
// for every version and for everyone who may export the work: the student, the other member of a
// team, the teacher and the mentor. Nobody else learns the style. Invented people and works only.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  createWorkExportFormatReader,
  createWorkExportReader,
  type WithActor,
} from "../../database/index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);

let db: TestDatabase;
beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  for (const file of ["institution", "mentorship", "work-reach", "citation-style"])
    await db.exec(readFileSync(new URL(`${file}.inc`, FIXTURES), "utf8"));
  await db.exec(`INSERT INTO ref VALUES ('team', '00000000-0000-4000-8000-0000000d0f01');
    SELECT pg_temp.add_work('ana', 'fak_a', 'z1'), pg_temp.add_work('dora', 'fak_a', 'z1');
    SELECT pg_temp.tick();`);
});
afterEach(async () => {
  await db.close();
});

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
const reader = createWorkExportFormatReader(withActor);
const readExport = createWorkExportReader(withActor);
const one = async (sql: string, args: unknown[]) =>
  (await db.query<{ value: string }>(sql, args)).rows[0]!.value;

/** The style `name` exports the work of `owner` in, or why the file is not made. */
async function styleFor(name: string, owner = "ana", revision: number | null = null) {
  const token = await one("SELECT token AS value FROM tok WHERE name = $1", [name]);
  const work = await one("SELECT val AS value FROM ref WHERE name = $1", [`doc_${owner}`]);
  try {
    return (await (await reader(token, work, revision))("saved")).citationStyle;
  } catch (error) {
    return error instanceof Error ? `failed: ${error.message}` : "failed";
  }
}
const styles = async (names: string[], owner = "ana", revision: number | null = null) => {
  const read: string[] = [];
  for (const name of names) read.push(await styleFor(name, owner, revision));
  return read;
};
async function availableFor(name: string, revision: number | null) {
  const token = await one("SELECT token AS value FROM tok WHERE name = $1", [name]);
  const work = await one("SELECT val AS value FROM ref WHERE name = 'doc_ana'", []);
  return (await readExport(token, work, revision)).status;
}
/** Submitted with a record of its rules, without a profile: only the style is under test. */
const submit = (owner: string, attempt: number, ago: string, revision = 1) =>
  db.exec(`SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.document_checkpoint
      (document_id, institution_id, revision, body, content_hash, created_at)
    SELECT document_id, institution_id, revision, 'Prvi odlomak.', content_hash, now()
      FROM evidence.document_revision
     WHERE document_id = pg_temp.val('doc_${owner}') AND revision = ${revision}
    ON CONFLICT DO NOTHING;
    RESET ROLE;
    SELECT pg_temp.submit('${owner}', ${attempt}, '${ago}', ${revision});
    ALTER TABLE evidence.submission_request DISABLE TRIGGER USER;
    UPDATE evidence.submission_request SET rules_source = 'click' WHERE rules_source IS NULL;
    ALTER TABLE evidence.submission_request ENABLE TRIGGER USER;`);
const change = (from: string | null, to: string, ago: string) =>
  db.exec(
    `SELECT pg_temp.style('fak_a', 'iva', ${from === null ? "NULL" : `'"${from}"'`}, '"${to}"', '${ago}')`,
  );
const secondRevision = () =>
  db.exec(`SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
    VALUES (pg_temp.val('doc_ana'), pg_temp.id('fak_a'), 2, 1, pg_temp.id('ana'), pg_temp.text_hash());
    RESET ROLE;`);

it("keeps the style of the submission for the student and the teacher, and follows the setting otherwise", async () => {
  const both = ["ana", "vesna"];
  expect(await styles(both)).toEqual(["fpzg", "fpzg"]);
  await change(null, "apa", "3 hours");
  await submit("ana", 1, "2 hours");
  await change("apa", "ieee", "1 hour");
  expect(await styles(both)).toEqual(["apa", "apa"]);
  expect(await styles(both, "ana", 1)).toEqual(["apa", "apa"]);
  expect(await styles(["dora", "vesna"], "dora")).toEqual(["ieee", "ieee"]);

  // The teacher's export keeps the returned submission's style. The author can export the draft.
  await db.exec("SELECT pg_temp.return_work('ana', 'vesna')");
  expect(await styles(both, "ana", 1)).toEqual(["apa", "apa"]);
  expect(await styles(both)).toEqual(["ieee", "apa"]);

  // After P2 is withdrawn, the teacher can still export the earlier returned P1.
  await secondRevision();
  await submit("ana", 2, "30 minutes", 2);
  await change("ieee", "fusnote", "10 minutes");
  expect(await styles(both, "ana", 1)).toEqual(["apa", "apa"]);
  expect(await styles(both, "ana", 2)).toEqual(["ieee", "ieee"]);
  await db.exec("SELECT pg_temp.withdraw('ana')");
  expect(await styleFor("ana", "ana", 2)).toBe("ieee");
  expect(await availableFor("vesna", 2)).toBe("not_found");
  expect(await availableFor("vesna", null)).toBe("found");
  expect(await styles(both)).toEqual(["fusnote", "apa"]);
});

it("gives both members of a team and the teacher one style, also after a member left", async () => {
  await change(null, "chicago", "3 hours");
  await submit("ana", 1, "2 hours");
  await change("chicago", "ieee", "1 hour");
  await db.exec(`INSERT INTO institution.assignment_team_setting
      (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by, document_mode)
    VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 4, 'student_choice', pg_temp.id('vesna'), 'shared_document');
    INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by)
    VALUES (pg_temp.id('team'), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'));
    INSERT INTO institution.work_team_member_event (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
    SELECT pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id(m.who), 'join', pg_temp.id('vesna'), 'teacher'
      FROM (VALUES ('ana'), ('dora')) AS m (who);
    INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
    VALUES (pg_temp.val('doc_ana'), pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id('ana'));`);
  const all = ["ana", "dora", "vesna"];
  expect(await styles(all)).toEqual(["chicago", "chicago", "chicago"]);
  await db.exec("SELECT pg_temp.withdraw('ana')");
  expect(await styles(["ana", "dora"], "ana", 1)).toEqual(["chicago", "chicago"]);
  expect(await styles(["ana", "dora"])).toEqual(["ieee", "ieee"]);
  expect(await availableFor("vesna", 1)).toBe("not_found");
  expect(await availableFor("vesna", null)).toBe("not_found");

  await db.exec(`INSERT INTO institution.work_team_member_event
      (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
    VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('team'), pg_temp.id('dora'), 'leave', pg_temp.id('vesna'), 'teacher')`);
  expect(await styleFor("ana", "ana", 1)).toBe("chicago");
  expect(await availableFor("vesna", 1)).toBe("not_found");
  expect(await styleFor("dora", "ana", 1)).toMatch(/^failed/u);
});

it("reads the style of a mentored work, which has no course, for the student and the mentor", async () => {
  await db.exec(`UPDATE ref SET val = '00000000-0000-4000-8000-0000000d0e04' WHERE name = 'doc_ana';
    SELECT pg_temp.add_work('ana', 'fak_a', 'zm1');`);
  await change(null, "vancouver", "3 hours");
  await submit("ana", 1, "2 hours");
  await change("vancouver", "apa", "1 hour");
  expect(await styles(["ana", "marko"])).toEqual(["vancouver", "vancouver"]);
  expect(await styleFor("vesna")).toMatch(/^failed/u);
});

// ED-POB-132: the title and the mentor a field prints go by the same submission as the style.
it("gives the fields the title and the holder of the submission, for the student and the teacher", async () => {
  const fieldsFor = async (name: string, revision: number | null = null) => {
    const token = await one("SELECT token AS value FROM tok WHERE name = $1", [name]);
    const work = await one("SELECT val AS value FROM ref WHERE name = 'doc_ana'", []);
    return (await (await reader(token, work, revision))("saved")).fields;
  };
  await db.exec(`INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
    VALUES (pg_temp.id('vesna'), pg_temp.id('fak_a'), 'Vesna', 'Ogledna'),
           (pg_temp.id('marko'), pg_temp.id('fak_a'), 'Marko', 'Ogledni');
    INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by, valid_from, valid_to)
    VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('vesna'), pg_temp.id('iva'), now() - interval '9 hours', now() - interval '1 hour'),
           (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('iva'), now() - interval '1 hour', NULL)`);
  await submit("ana", 1, "2 hours");
  for (const name of ["ana", "vesna"]) {
    expect(await fieldsFor(name, 1)).toEqual({ title: "Z1", mentor: "Vesna Ogledna" });
    expect(await fieldsFor(name)).toEqual({ title: "Z1", mentor: "Vesna Ogledna" });
  }
  await db.exec("SELECT pg_temp.withdraw('ana')");
  expect(await fieldsFor("ana", 1)).toEqual({ title: "Z1", mentor: "Vesna Ogledna" });
  expect(await fieldsFor("ana")).toEqual({ title: "Z1", mentor: "Marko Ogledni" });
  expect(await availableFor("vesna", 1)).toBe("not_found");
  expect(await availableFor("vesna", null)).toBe("not_found");
});

it("tells nobody else the style, one answer for all of them", async () => {
  await change(null, "apa", "3 hours");
  await submit("ana", 1, "2 hours");
  const others = await styles(["dora", "marko", "iva", "nina", "petra", "tomo"]);
  expect(new Set(others).size).toBe(1);
  expect(others[0]).toMatch(/^failed/u);
});
