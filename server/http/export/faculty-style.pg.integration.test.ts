// FAK-4-SRV: over the real database, the citation style of a work comes from the faculty whose
// rules it follows, without a confirmation by anybody: the same for the student and the teacher; a
// template or a setting comes first; a submitted work keeps the style of its submission; nobody
// else learns it. Where Lekta has no style the student chooses one, until the work is submitted.
// The profiles are Lekta's; people and works are invented.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  createWorkCitationStyleWriter,
  createWorkExportFormatReader,
  createWorkFacultyStyleReader,
  type WithActor,
} from "../../database/index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const FPZG = "fpzg-nacionalna-sigurnost-diplomski";
const FFZG = "ffzg-psihologija-diplomski";
const OF_FPZG = { id: "hr:fpzg", family: "fpzg", confirmed: true };
const OF_FFZG = { id: "hr:ffzg-apa7", family: "apa", confirmed: true } as const;
const NONE = { id: null, family: null, confirmed: false };
const chosen = (family: string) => ({ id: null, family, confirmed: true });

let db: TestDatabase;
beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  for (const file of ["institution", "mentorship", "work-reach", "citation-style"])
    await db.exec(readFileSync(new URL(`${file}.inc`, FIXTURES), "utf8"));
  // A profile set by the institution does not reach an essay, the kind of the fixture (D-349).
  await db.exec(`ALTER TABLE institution.assignment_version DISABLE TRIGGER USER;
    UPDATE institution.assignment_version SET work_type = 'master_thesis';
    ALTER TABLE institution.assignment_version ENABLE TRIGGER USER;
    SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
    SELECT pg_temp.tick();`);
});
afterEach(async () => {
  await db.close();
});

const lastChoice = async () =>
  (
    await db.query<{ value: string }>(
      "SELECT coalesce(max(id), 0)::text AS value FROM institution.work_citation_style_choice",
    )
  ).rows[0]!.value;

const withActor: WithActor = async (token, run) => {
  const before = await lastChoice();
  await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
  await db.exec("SET LOCAL ROLE ductus_app");
  try {
    return await run({
      async query<Row>(sql: string, args?: readonly unknown[]) {
        const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
        return { rows, rowCount: rows.length };
      },
    });
  } catch (error) {
    // The application's withActor rolls its transaction back; the one of the test goes on.
    await db.exec(`RESET ROLE;
      ALTER TABLE institution.work_citation_style_choice DISABLE TRIGGER USER;
      DELETE FROM institution.work_citation_style_choice WHERE id > ${before};
      ALTER TABLE institution.work_citation_style_choice ENABLE TRIGGER USER;`);
    throw error;
  } finally {
    await db.exec("RESET ROLE");
  }
};
const one = async (sql: string, name: string) =>
  (await db.query<{ value: string }>(sql, [name])).rows[0]!.value;
const tokenOf = (name: string) => one("SELECT token AS value FROM tok WHERE name = $1", name);
const work = (student = "ana") =>
  one("SELECT val AS value FROM ref WHERE name = $1", `doc_${student}`);
const read = createWorkFacultyStyleReader(withActor);
const write = createWorkCitationStyleWriter(withActor);
const styleFor = async (name: string, student = "ana") =>
  read(await tokenOf(name), await work(student));
const choose = async (
  name: string,
  style: Parameters<typeof write>[2],
  student = "ema",
): ReturnType<typeof write> => write(await tokenOf(name), await work(student), style);

/** The author's style and export agree. A teacher can still see the returned submission's style. */
async function style(
  student = "ana",
  teacher = "vesna",
  teacherExpected?: Awaited<ReturnType<typeof styleFor>>,
) {
  const own = await styleFor(student, student);
  expect(await styleFor(teacher, student), "the teacher's").toEqual(teacherExpected ?? own);
  const format = await createWorkExportFormatReader(withActor)(
    await tokenOf(student),
    await work(student),
    null,
  );
  expect((await format("saved")).workCitationStyle, "the export's").toEqual(own);
  return own;
}
const facultyProfile = (profile: string, faculty = "fak_a") =>
  db.exec(`DELETE FROM settings.value WHERE key = 'lekta.profile' AND institution_id = pg_temp.id('${faculty}');
    INSERT INTO settings.value (level, institution_id, key, value)
    VALUES ('institution', pg_temp.id('${faculty}'), 'lekta.profile', '"${profile}"')`);
const setting = (from: string | null, to: string, ago: string) =>
  db.exec(
    `SELECT pg_temp.style('fak_a', 'iva', ${from === null ? "NULL" : `'"${from}"'`}, '"${to}"', '${ago}')`,
  );
/** Submitted with a record of its rules: the profile of that moment. */
const submit = (ago: string, profile: string, student = "ana") =>
  db.exec(`SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.document_checkpoint
      (document_id, institution_id, revision, body, content_hash, created_at)
    SELECT document_id, institution_id, revision, 'Prvi odlomak.', content_hash, now()
      FROM evidence.document_revision
     WHERE document_id = pg_temp.val('doc_${student}') AND revision = 1;
    RESET ROLE;
    SELECT pg_temp.submit('${student}', 1, '${ago}');
    ALTER TABLE evidence.submission_request DISABLE TRIGGER USER;
    UPDATE evidence.submission_request SET rules_source = 'click', rules_profile_id = '${profile}';
    ALTER TABLE evidence.submission_request ENABLE TRIGGER USER;`);

it("comes from the faculty by itself, and names none without one, never FPZG", async () => {
  expect(await style()).toEqual(NONE);
  await facultyProfile(FFZG);
  expect(await style()).toEqual(OF_FFZG);
  await facultyProfile(FPZG);
  expect(await style()).toEqual(OF_FPZG);
  await setting(null, "ieee", "1 hour");
  expect(await style()).toEqual(chosen("ieee"));
});

it("keeps the faculty and setting of the submission in the teacher's view after return", async () => {
  await facultyProfile(FFZG);
  await submit("2 hours", FFZG);
  await facultyProfile(FPZG);
  expect(await style()).toEqual(OF_FFZG);
  await setting(null, "vancouver", "1 hour");
  expect(await style()).toEqual(OF_FFZG);
  await db.exec("SELECT pg_temp.return_work('ana', 'vesna')");
  expect(await style("ana", "vesna", OF_FFZG)).toEqual(chosen("vancouver"));
});

it("tells nobody else the style, one answer for all of them", async () => {
  await facultyProfile(FFZG);
  for (const name of ["dora", "marko", "iva", "nina", "petra", "tomo"])
    expect(await styleFor(name), name).toBe("not_found");
  expect(await read(await tokenOf("ana"), "nepoznat-rad")).toBe("not_found");
  expect(await read("Z".repeat(43), await work())).toBe("unauthenticated");
});

const ADU = "adu-dramaturgija-diplomski";
const ofStudent = <T extends string>(family: T) => ({ id: null, family, confirmed: false });
/** A third institution: Ksenija its administrator, Luka the teacher and Ema the student of K4. */
const thirdInstitution = () =>
  db.exec(`SET CONSTRAINTS ALL DEFERRED;
    INSERT INTO person (name, id, institution_id, faculty)
      SELECT name, ('00000000-0000-4000-8000-0000000001' || n)::uuid,
             '00000000-0000-4000-8000-00000000000c'::uuid, 'fak-c'
        FROM (VALUES ('ksenija', '11'), ('luka', '12'), ('ema', '13')) AS p (name, n);
    INSERT INTO tok VALUES ('ksenija', repeat('P', 43)), ('luka', repeat('Q', 43)), ('ema', repeat('R', 43));
    INSERT INTO ref SELECT name, id::text FROM person WHERE faculty = 'fak-c';
    INSERT INTO ref VALUES ('fak_c', '00000000-0000-4000-8000-00000000000c'),
      ('k4', '00000000-0000-4000-8000-0000000000c4'), ('z4', '00000000-0000-4000-8000-0000000000a4'),
      ('doc_ema', '00000000-0000-4000-8000-0000000d0e04');
    INSERT INTO identity.institution (id, slug) VALUES (pg_temp.id('fak_c'), 'fak-c');
    INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
      SELECT id, institution_id, 'https://issuer.test', 'sub-' || name, name || '@fak-c.example'
        FROM person WHERE faculty = 'fak-c';
    INSERT INTO identity.student_affiliation (user_id, institution_id)
      SELECT id, institution_id FROM person WHERE faculty = 'fak-c';
    INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
      SELECT sha256(convert_to(t.token, 'UTF8')), p.id, p.institution_id, now() + interval '1 hour'
        FROM person p JOIN tok t USING (name) WHERE p.faculty = 'fak-c';
    INSERT INTO institution.institution_settings
        (institution_id, display_name, enrollment_attempt_limit, enrollment_attempt_window)
      VALUES (pg_temp.id('fak_c'), 'Fakultet C (test)', 5, '15 minutes');
    SELECT institution.appoint_institution_admin(pg_temp.id('ksenija'), 'Zahtjev ksenija/2026');
    INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
      VALUES (pg_temp.id('fak_c'), pg_temp.id('luka'), 'teacher', pg_temp.id('ksenija'), now());
    INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
      VALUES (pg_temp.id('k4'), pg_temp.id('fak_c'), 'K4', '2026/2027', 'encouraged', pg_temp.id('luka'));
    INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
      SELECT pg_temp.id('k4'), pg_temp.id('fak_c'), pg_temp.id(name), role
        FROM (VALUES ('luka', 'teacher'), ('ema', 'student')) AS m (name, role);
    INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
      VALUES (pg_temp.id('z4'), pg_temp.id('k4'), pg_temp.id('fak_c'), 1, pg_temp.id('luka'));
    INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type,
        opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
      VALUES (pg_temp.id('z4'), 1, 'Z4', 'Upute.', 'master_thesis', now(), now() + interval '30 days',
        'encouraged', '{translation}', 'basic', true, pg_temp.id('luka'));
    INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
      VALUES (pg_temp.id('z4'), 1, pg_temp.id('ema'), pg_temp.id('fak_c'));
    SELECT pg_temp.add_work('ema', 'fak_c', 'z4');
    SELECT pg_temp.tick();`);
const stored = async () =>
  (
    await db.query<{ value: string }>(
      "SELECT coalesce(string_agg(coalesce(style, '-'), ' ' ORDER BY id), '') AS value FROM institution.work_citation_style_choice",
    )
  ).rows[0]!.value;
/** The clock of the test stands still, so what was chosen so far moves back. */
const earlier = () =>
  db.exec(`ALTER TABLE institution.work_citation_style_choice DISABLE TRIGGER USER;
    UPDATE institution.work_citation_style_choice SET chosen_at = chosen_at - interval '3 hours';
    ALTER TABLE institution.work_citation_style_choice ENABLE TRIGGER USER;`);

it("gives two institutions their own styles and lets a student of a third one choose", async () => {
  await thirdInstitution();
  await db.exec("SELECT pg_temp.add_work('tomo', 'fak_b', 'z3'); SELECT pg_temp.tick();");
  await facultyProfile(FFZG);
  await facultyProfile(FPZG, "fak_b");
  await facultyProfile(ADU, "fak_c");
  expect(await style("ana", "vesna")).toEqual(OF_FFZG);
  expect(await style("tomo", "petra")).toEqual(OF_FPZG);
  expect(await style("ema", "luka")).toEqual(NONE);

  expect(await choose("ema", "chicago")).toEqual(ofStudent("chicago"));
  expect(await style("ema", "luka")).toEqual(ofStudent("chicago"));
  expect(await choose("ema", null)).toEqual(NONE);
  expect(await style("ema", "luka")).toEqual(NONE);

  // Where a style is known, by the faculty or by a setting, nothing is chosen nor stored.
  expect(await choose("ana", "chicago", "ana")).toBe("conflict");
  expect(await choose("tomo", null, "tomo")).toBe("conflict");
  await setting(null, "ieee", "1 hour");
  expect(await choose("ana", "chicago", "ana")).toBe("conflict");
  expect(await stored()).toBe("chicago -");
  expect(await style("ana", "vesna")).toEqual(chosen("ieee"));
  expect(await style("tomo", "petra")).toEqual(OF_FPZG);
});

it("keeps the student's choice on the teacher's copy while the author resumes editing", async () => {
  await thirdInstitution();
  await facultyProfile(ADU, "fak_c");
  await choose("ema", "vancouver");
  await earlier();
  await submit("1 hour", ADU, "ema");
  for (const other of ["apa", "vancouver", null] as const)
    expect(await choose("ema", other), String(other)).toBe("conflict");
  expect(await style("ema", "luka")).toEqual(ofStudent("vancouver"));
  // A style the faculty gets later is not the one of the submission.
  await facultyProfile(FPZG, "fak_c");
  expect(await style("ema", "luka")).toEqual(ofStudent("vancouver"));
  await db.exec("SELECT pg_temp.return_work('ema', 'luka')");
  expect(await style("ema", "luka", ofStudent("vancouver"))).toEqual(OF_FPZG);
  expect(await choose("ema", "apa")).toBe("conflict");
  await facultyProfile(ADU, "fak_c");
  expect(await choose("ema", "apa")).toEqual(ofStudent("apa"));
  expect(await stored()).toBe("vancouver apa");
});

it("lets nobody but the student of the work choose, one answer for all of them", async () => {
  await thirdInstitution();
  for (const name of ["luka", "ksenija", "ana", "vesna", "iva", "tomo"])
    expect(await choose(name, "apa"), name).toBe("not_found");
  // Not even where the style is known: the teacher learns no more than that.
  await facultyProfile(FPZG, "fak_c");
  expect(await choose("luka", "apa")).toBe("not_found");
  expect(await write(await tokenOf("ema"), "nepoznat-rad", "apa")).toBe("not_found");
  expect(await write("Z".repeat(43), await work("ema"), "apa")).toBe("unauthenticated");
  expect(await stored()).toBe("");
});
