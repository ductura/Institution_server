// FAK-4-SRV: over the real database, the citation style of a work comes from the faculty whose
// rules it follows, without a confirmation by anybody: the same for the student and the teacher; a
// template or a setting comes first; a submitted work keeps the style of its submission; nobody
// else learns it. The profiles are Lekta's; people and works are invented.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  createWorkExportFormatReader,
  createWorkFacultyStyleReader,
  type WithActor,
} from "../../database/index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const FPZG = "fpzg-nacionalna-sigurnost-diplomski";
const FFZG = "ffzg-psihologija-diplomski";
const OF_FPZG = { id: "hr:fpzg", family: "fpzg", confirmed: true };
const OF_FFZG = { id: "hr:ffzg-apa7", family: "apa", confirmed: true };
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
const one = async (sql: string, name: string) =>
  (await db.query<{ value: string }>(sql, [name])).rows[0]!.value;
const tokenOf = (name: string) => one("SELECT token AS value FROM tok WHERE name = $1", name);
const work = () => one("SELECT val AS value FROM ref WHERE name = $1", "doc_ana");
const read = createWorkFacultyStyleReader(withActor);
const styleFor = async (name: string) => read(await tokenOf(name), await work());

/** The style of Ana's work: one answer for her, her teacher and the export of the work. */
async function style() {
  const own = await styleFor("ana");
  expect(await styleFor("vesna"), "the teacher's").toEqual(own);
  const format = await createWorkExportFormatReader(withActor)(
    await tokenOf("ana"),
    await work(),
    null,
  );
  expect((await format("saved")).workCitationStyle, "the export's").toEqual(own);
  return own;
}
const facultyProfile = (profile: string) =>
  db.exec(`DELETE FROM settings.value WHERE key = 'lekta.profile';
    INSERT INTO settings.value (level, institution_id, key, value)
    VALUES ('institution', pg_temp.id('fak_a'), 'lekta.profile', '"${profile}"')`);
const setting = (from: string | null, to: string, ago: string) =>
  db.exec(
    `SELECT pg_temp.style('fak_a', 'iva', ${from === null ? "NULL" : `'"${from}"'`}, '"${to}"', '${ago}')`,
  );
/** Submitted with a record of its rules: the profile of that moment. */
const submit = (ago: string, profile: string) =>
  db.exec(`SELECT pg_temp.submit('ana', 1, '${ago}');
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

it("keeps the faculty and the setting of the submission until the work is returned", async () => {
  await facultyProfile(FFZG);
  await submit("2 hours", FFZG);
  await facultyProfile(FPZG);
  expect(await style()).toEqual(OF_FFZG);
  await setting(null, "vancouver", "1 hour");
  expect(await style()).toEqual(OF_FFZG);
  await db.exec("SELECT pg_temp.return_work('ana', 'vesna')");
  expect(await style()).toEqual(chosen("vancouver"));
});

it("tells nobody else the style, one answer for all of them", async () => {
  await facultyProfile(FFZG);
  for (const name of ["dora", "marko", "iva", "nina", "petra", "tomo"])
    expect(await styleFor(name), name).toBe("not_found");
  expect(await read(await tokenOf("ana"), "nepoznat-rad")).toBe("not_found");
  expect(await read("Z".repeat(43), await work())).toBe("unauthenticated");
});
