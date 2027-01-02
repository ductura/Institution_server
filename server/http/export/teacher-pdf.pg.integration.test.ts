// LEKTA-PDF-NASTAVNIK (DAN-1683; attack plan Ductus#2096 with addition 1): over the real database,
// the PDF of a work reaches a teacher exactly when the Word file does, whatever the relation or the
// state of the work, only under the assignment of the work, and leaves the same row in the access
// log. The student and the mentor keep their own path. Invented people, works and texts only.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createWorkExportReader, type WithActor } from "../../database/index.ts";
import { readPdfSource } from "./read-source.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const TEXT = "Prvi odlomak.";
const PEOPLE = "ana,dora,boris,vesna,marko,iva,nina,lea,petra,tomo".split(",");
const WORKS = { ana: "z1", dora: "z1", tomo: "z3", thesis: "zm1" } as const;
type Work = keyof typeof WORKS;

let db: TestDatabase;
/** The statements of the readers, to see which of them reached the text. */
let asked: string[];
beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  for (const file of ["institution", "mentorship", "work-reach", "citation-style"])
    await db.exec(readFileSync(new URL(`${file}.inc`, FIXTURES), "utf8"));
  await db.exec(`INSERT INTO ref VALUES ('doc_thesis', '00000000-0000-4000-8000-0000000d0e04'),
      ('team', '00000000-0000-4000-8000-0000000d0f01'), ('group', '00000000-0000-4000-8000-0000000d0f02');
    SELECT pg_temp.add_work('ana', 'fak_a', 'z1'), pg_temp.add_work('dora', 'fak_a', 'z1'), pg_temp.add_work('tomo', 'fak_b', 'z3');
    UPDATE ref SET name = 'keep' WHERE name = 'doc_ana';
    UPDATE ref SET name = 'doc_ana' WHERE name = 'doc_thesis';
    SELECT pg_temp.add_work('ana', 'fak_a', 'zm1');
    UPDATE ref SET name = 'doc_thesis' WHERE name = 'doc_ana';
    UPDATE ref SET name = 'doc_ana' WHERE name = 'keep';
    SELECT pg_temp.tick();
    SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
    SELECT document_id, institution_id, 1, '${TEXT}', content_hash, now() FROM evidence.document_revision
     WHERE revision = 1 AND document_id IN (SELECT val FROM ref WHERE name LIKE 'doc\\_%');
    RESET ROLE;`);
  asked = [];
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
        asked.push(sql);
        const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
        return { rows, rowCount: rows.length };
      },
    });
  } finally {
    await db.exec("RESET ROLE");
  }
};
const pdf = readPdfSource(withActor);
const word = createWorkExportReader(withActor);
const one = async (sql: string, args: unknown[] = []) =>
  (await db.query<{ value: string }>(sql, args)).rows[0]!.value;
const token = (name: string) => one("SELECT token AS value FROM tok WHERE name = $1", [name]);
const val = (name: string) => one("SELECT val AS value FROM ref WHERE name = $1", [name]);

const pdfFor = async (name: string, work: Work, assignment: string = WORKS[work]) =>
  pdf(await token(name), await val(assignment), await val(`doc_${work}`));
const wordFor = async (name: string, work: Work) =>
  word(await token(name), await val(`doc_${work}`), null);
/** The rows of the access log: who read whose work, as what. */
const log = () =>
  one(`SELECT coalesce(string_agg(format('%s|%s|%s', p.name, l.reader_role, l.surface), ' ' ORDER BY p.name, l.opened_at), '') AS value
    FROM audit.access_log l JOIN person p ON p.id = l.reader_id`);
const submit = (owner: "ana" | "dora" | "tomo") =>
  db.exec(`SELECT pg_temp.submit('${owner}', 1, '2 hours');
    ALTER TABLE evidence.submission_request DISABLE TRIGGER USER;
    UPDATE evidence.submission_request SET rules_source = 'click' WHERE rules_source IS NULL;
    ALTER TABLE evidence.submission_request ENABLE TRIGGER USER;`);

async function submitWorks() {
  await submit("ana");
  await submit("dora");
  await submit("tomo");
}

/** Everyone who gets the PDF as a teacher; fails where a teacher's Word file and PDF differ. */
async function teachers(): Promise<string> {
  const reached: string[] = [];
  for (const work of Object.keys(WORKS) as Work[]) {
    // The student, the team and the mentor have their own path, with their own tests.
    const own = work === "tomo" ? ["tomo"] : work === "thesis" ? ["ana", "marko"] : ["ana", "dora"];
    for (const name of PEOPLE.filter((person) => !own.includes(person))) {
      const [file, source] = [await wordFor(name, work), await pdfFor(name, work)];
      expect(source.status, `${name}, ${work}`).toBe(file.status);
      if (file.status !== "found" || source.status !== "found") continue;
      expect(source).toMatchObject({ body: file.body, kind: file.kind, student: "" });
      reached.push(`${name}:${work}`);
    }
  }
  return reached.join(" ");
}

it("follows the Word file for every teacher through the states of a work", async () => {
  expect(await teachers()).toBe("");
  expect(await pdfFor("vesna", "ana")).toEqual({ status: "not_found" });
  expect(await log()).toBe("");
  await submitWorks();
  expect(await teachers()).toBe("vesna:ana vesna:dora petra:tomo");
  expect(await pdfFor("vesna", "ana")).toMatchObject({
    status: "found",
    kind: "submitted",
    institution: "Fakultet A (test)",
    title: "Z1",
    student: "",
    citationStyle: "fpzg",
  });
  await db.exec("SELECT pg_temp.return_work('ana', 'vesna')");
  expect(await teachers()).toBe("vesna:ana vesna:dora petra:tomo");
  await db.exec("SELECT pg_temp.withdraw('ana')");
  expect(await teachers()).toBe("vesna:dora petra:tomo");
});

it("follows the Word file when the relation of the teacher or the student changes", async () => {
  await submitWorks();
  // Marko joins the course after both works began: they stay closed to him, as in Word.
  await db.exec(`INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
    VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher')`);
  expect(await teachers()).toBe("vesna:ana vesna:dora petra:tomo");
  // He was there before them: he reads them too.
  await db.exec(`UPDATE institution.course_member SET member_from = member_from - interval '1 hour'
    WHERE user_id = pg_temp.id('marko') AND course_id = pg_temp.id('k1')`);
  expect(await teachers()).toBe("vesna:ana marko:ana vesna:dora marko:dora petra:tomo");
  // A student who left the course keeps a work the teacher may read.
  await db.exec(`UPDATE institution.course_member SET member_to = now()
    WHERE user_id = pg_temp.id('dora') AND course_id = pg_temp.id('k1')`);
  expect(await teachers()).toBe("vesna:ana marko:ana vesna:dora marko:dora petra:tomo");
  // The teacher left it: nothing more.
  await db.exec(`UPDATE institution.course_member SET member_to = now()
    WHERE user_id = pg_temp.id('vesna') AND course_id = pg_temp.id('k1')`);
  expect(await teachers()).toBe("marko:ana marko:dora petra:tomo");
});

it("follows the Word file for the teacher of a seminar group", async () => {
  await db.exec(`INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
    VALUES (pg_temp.id('group'), pg_temp.id('k1'), pg_temp.id('fak_a'), 'Grupa A', pg_temp.id('vesna'));
    INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
    VALUES (pg_temp.id('group'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('vesna'), now() - interval '1 hour');
    INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by, valid_from)
    VALUES (pg_temp.id('group'), pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('vesna'), now() - interval '1 hour');`);
  await submitWorks();
  expect(await teachers()).toBe("vesna:ana marko:ana vesna:dora petra:tomo");
  expect(await log()).toContain("marko|seminar_teacher|replay");
});

it("follows the Word file for the shared document of a team", async () => {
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
  await submitWorks();
  expect(await teachers()).toBe("vesna:ana vesna:dora petra:tomo");
  // The other member has the Word file, but stays on the path of the student, which holds only
  // the holder's own work: a gap of the PDF from before, for a task of its own.
  expect(await wordFor("dora", "ana")).toMatchObject({ status: "found" });
  expect(await pdfFor("dora", "ana")).toEqual({ status: "not_found" });
});

it("follows the Word file while the assignment hides the names", async () => {
  const real = await val("doc_ana");
  await db.exec(
    `SELECT pg_temp.ask('vesna', 'SELECT collaboration.set_anonymous_grading({z1}, true)::text')`,
  );
  await submitWorks();
  // The id of the work is no longer an address for a teacher, in either file.
  expect(await teachers()).toBe("petra:tomo");
  const label = await one(
    `SELECT pg_temp.ask('vesna', format('SELECT shown_id FROM collaboration.shown_work_refs(ARRAY[%L])', $1::text)) AS value`,
    [real],
  );
  expect(label).not.toBe(real);
  await db.query("UPDATE ref SET val = $1 WHERE name = 'doc_ana'", [label]);
  expect(await wordFor("vesna", "ana")).toMatchObject({ status: "found", body: TEXT });
  const source = await pdfFor("vesna", "ana");
  expect(source).toMatchObject({ status: "found", body: TEXT, student: "" });
  // The label is nobody else's address, and no other assignment's.
  expect(await teachers()).toBe("vesna:ana petra:tomo");
  expect(await pdfFor("vesna", "ana", "z2")).toEqual({ status: "not_found" });
});

it("gives no file of a practice work, as Word does not", async () => {
  await submitWorks();
  await db.exec(`ALTER TABLE institution.assignment DISABLE TRIGGER USER;
    UPDATE institution.assignment SET is_practice = true WHERE id = pg_temp.id('z1');
    ALTER TABLE institution.assignment ENABLE TRIGGER USER;`);
  expect(await teachers()).toBe("petra:tomo");
  expect(await log()).toBe("petra|teacher|replay");
});

it("refuses a work under another assignment before its text is read, and logs nothing", async () => {
  await submitWorks();
  // Vesna also teaches K2, so both assignments are hers.
  await db.exec(`INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
    VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('vesna'), 'teacher')`);
  for (const [name, work, assignment] of [
    ["vesna", "ana", "z2"],
    ["vesna", "tomo", "z1"],
    ["vesna", "tomo", "z3"],
    ["petra", "ana", "z3"],
    ["petra", "ana", "z1"],
    ["iva", "ana", "z1"],
    ["vesna", "thesis", "zm1"],
    ["vesna", "ana", "nobody"],
  ] as const)
    expect(await pdfFor(name, work, assignment), `${name} ${work} ${assignment}`).toEqual({
      status: "not_found",
    });
  expect(await pdf(await token("vesna"), await val("z1"), "doc-nema")).toEqual({
    status: "not_found",
  });
  for (const name of ["anon", "expired", "closed", "unknown"])
    expect(await pdfFor(name, "ana"), name).toEqual({ status: "unauthorized" });
  expect(asked.filter((sql) => sql.includes("app.read_work_export("))).toEqual([]);
  expect(await log()).toBe("");
  // The case of the letters in an address does not matter.
  const [teacher, assignment, work] = [await token("vesna"), await val("z1"), await val("doc_ana")];
  expect(await pdf(teacher, assignment.toUpperCase(), work)).toMatchObject({ status: "found" });
});

it("leaves the row of the Word file in the access log, one in five minutes", async () => {
  const earlier = () =>
    db.exec(`ALTER TABLE audit.access_log DISABLE TRIGGER USER;
      UPDATE audit.access_log SET opened_at = opened_at - interval '5 minutes';
      ALTER TABLE audit.access_log ENABLE TRIGGER USER;`);
  await submit("ana");
  const row = "vesna|teacher|replay";
  await wordFor("vesna", "ana");
  await pdfFor("vesna", "ana");
  await pdfFor("vesna", "ana");
  expect(await log()).toBe(row);
  await earlier();
  await pdfFor("vesna", "ana");
  await wordFor("vesna", "ana");
  expect(await log()).toBe(`${row} ${row}`);
});

it("keeps the path of the student and the mentor", async () => {
  // No text of theirs is published here: the older answer stays, never the teacher's file.
  expect(await wordFor("ana", "ana")).toMatchObject({ status: "found" });
  expect(await pdfFor("ana", "ana")).toEqual({ status: "not_found" });
  expect(await pdfFor("ana", "ana", "z2")).toEqual({ status: "not_found" });
  expect(await pdfFor("marko", "thesis")).toEqual({ status: "not_found" });
  expect(asked.filter((sql) => sql.includes("app.read_work_export("))).toHaveLength(1);
  // The row of the mentor's own path, as before.
  expect(await log()).toBe("marko|mentor|live_view");
});
