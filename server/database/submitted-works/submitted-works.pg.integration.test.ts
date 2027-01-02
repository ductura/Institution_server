// LEKTA-IZVOZ-STIL (DAN-1678; attack plan Ductus#2090, scenarios 21 and 22): over the real
// database, a file of the Merlin package and the repository package print the citations in the
// style of the submission whose text they carry, also after the institution chose another style.
// Invented people and works only.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../index.ts";
import {
  createRepositoryPackageReader,
  createRepositoryPackageSecondReader,
} from "../repository-package/index.ts";
import { createRepositoryDetailsStore } from "../repository-details/index.ts";
import { readSubmittedRevisionStyles } from "../settings/index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);

let db: TestDatabase;
beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  for (const file of ["institution", "mentorship", "work-reach", "citation-style"])
    await db.exec(readFileSync(new URL(`${file}.inc`, FIXTURES), "utf8"));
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
const one = async (sql: string, args: unknown[]) =>
  (await db.query<{ value: string }>(sql, args)).rows[0]!.value;
const tokenOf = (name: string) => one("SELECT token AS value FROM tok WHERE name = $1", [name]);
const valueOf = (name: string) => one("SELECT val AS value FROM ref WHERE name = $1", [name]);
const change = (from: string | null, to: string, ago: string) =>
  db.exec(
    `SELECT pg_temp.style('fak_a', 'iva', ${from === null ? "NULL" : `'"${from}"'`}, '"${to}"', '${ago}')`,
  );
const submit = (attempt: number, ago: string, revision = 1) =>
  db.exec(`SELECT pg_temp.submit('ana', ${attempt}, '${ago}', ${revision})`);

async function prepareClassWork() {
  await db.exec(`SELECT pg_temp.add_work('ana', 'fak_a', 'z1'); SELECT pg_temp.tick();
    SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
    VALUES (pg_temp.val('doc_ana'), pg_temp.id('fak_a'), 1, 'Prvi odlomak.');
    UPDATE evidence.document SET current_revision = 1 WHERE id = pg_temp.val('doc_ana');
    RESET ROLE;`);
}

async function submitClassWork(ago?: string) {
  const [work, student] = await Promise.all([valueOf("doc_ana"), tokenOf("ana")]);
  const requested = await withActor(student, (tx) =>
    tx.query<{ outcome: string; id: string | null }>(
      "SELECT outcome, submission_request_id::text AS id FROM app.request_submission($1, 1)",
      [work],
    ),
  );
  const request = requested.rows[0];
  expect(request?.outcome).toBe("requested");
  if (!request?.id) throw new Error("expected a submission request");
  if (ago !== undefined) {
    // Keep distinct requested minutes without waiting for the clock during the test.
    await db.exec("ALTER TABLE evidence.submission_request DISABLE TRIGGER USER");
    try {
      await db.query(
        "UPDATE evidence.submission_request SET requested_at = now() - $2::interval WHERE id = $1",
        [request.id, ago],
      );
    } finally {
      await db.exec("ALTER TABLE evidence.submission_request ENABLE TRIGGER USER");
    }
  }
  const artifactHash = await one("SELECT pg_temp.text_hash() AS value", []);
  const recorded = await withActor(student, (tx) =>
    tx.query<{ outcome: string }>("SELECT outcome FROM app.record_submission($1, $2)", [
      request.id,
      artifactHash,
    ]),
  );
  expect(recorded.rows[0]?.outcome).toBe("recorded");
}

/** As if the only submission was made under this version of the printing. */
async function printedUnder(version: number | null) {
  await db.exec(`ALTER TABLE evidence.submission_request DISABLE TRIGGER USER;
    UPDATE evidence.submission_request SET print_version = ${version};
    ALTER TABLE evidence.submission_request ENABLE TRIGGER USER;`);
}

/** The styles `name` reads for the text of Ana's `revision`. */
async function stylesFor(name: string, revision = 1) {
  const [studentId, documentId, assignmentId] = await Promise.all([
    valueOf("ana"),
    valueOf("doc_ana"),
    valueOf("z1"),
  ]);
  const read = await withActor(await tokenOf(name), (tx) =>
    readSubmittedRevisionStyles(tx, assignmentId, [{ studentId, documentId, revision }]),
  );
  return [...read.values()];
}

it("gives the style of the submission of the printed revision, and none once another one holds", async () => {
  await prepareClassWork();
  expect(await stylesFor("vesna")).toEqual([]);
  await change(null, "apa", "3 hours");
  await submitClassWork("2 hours");
  await change("apa", "ieee", "1 hour");
  const first = await stylesFor("vesna");
  expect(first).toEqual([
    {
      requestedMinute: expect.any(String),
      citationStyle: "apa",
      printVersion: 1,
      fields: { title: "Z1", mentor: null },
    },
  ]);
  expect(first[0]!.requestedMinute).toMatch(/:00\.000Z$/u);
  // Neither another teacher nor the student reads the list of the class.
  expect(await stylesFor("marko")).toEqual([]);
  expect(await stylesFor("ana")).toEqual([]);

  // Returned: nothing holds. The same revision again: its own style and minute.
  const work = await valueOf("doc_ana");
  const returned = await withActor(await tokenOf("vesna"), (tx) =>
    tx.query<{ outcome: string }>(
      "SELECT outcome FROM app.return_work_for_revision($1, 'Dopuni treći odlomak.', NULL)",
      [work],
    ),
  );
  expect(returned.rows[0]?.outcome).toBe("returned");
  expect(await stylesFor("vesna")).toEqual([]);
  await submitClassWork();
  const again = await stylesFor("vesna");
  expect(again).toMatchObject([{ citationStyle: "ieee" }]);
  expect(again[0]!.requestedMinute).not.toBe(first[0]!.requestedMinute);
  expect(await stylesFor("vesna", 2)).toEqual([]);
});

it("prints the package of a defended thesis in the style it was submitted in", async () => {
  await db.exec(`SELECT pg_temp.add_work('ana', 'fak_a', 'zm1'); SELECT pg_temp.tick();
    INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
    VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), 'Ana', 'Ogledna');
    SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
    VALUES (pg_temp.val('doc_ana'), pg_temp.id('fak_a'), 1, 'Prvi odlomak.', pg_temp.text_hash(), now());
    RESET ROLE;`);
  await change(null, "vancouver", "3 hours");
  await submit(1, "2 hours");
  const work = await valueOf("doc_ana");
  await withActor(await tokenOf("marko"), (tx) =>
    tx.query("SELECT * FROM app.set_work_thesis_stage($1, 'defended', '2026-12-01T09:00:00Z')", [
      work,
    ]),
  );
  await change("vancouver", "apa", "1 hour");
  const read = createRepositoryPackageReader(withActor);
  expect(await read(await tokenOf("ana"), work)).toMatchObject({
    status: "found",
    revision: 1,
    citationStyle: "vancouver",
    // Marko mentors the thesis; the fixture gives him no name.
    fields: { title: "ZM1", mentor: null },
  });
  // ED-NOV-02-SRV: the second version reads the record of the same student in the same transaction.
  const second = createRepositoryPackageSecondReader(withActor);
  const details = {
    language: "hr",
    titles: [{ language: "hr", text: "Ogledni naslov" }],
    abstracts: [],
    keywords: [],
    funding: null,
    statement: null,
    access: null,
  };
  await createRepositoryDetailsStore(withActor).save(await tokenOf("ana"), work, 0, details);
  expect(await second(await tokenOf("ana"), work)).toMatchObject({
    status: "found",
    details,
    attachments: [],
  });
  for (const name of ["marko", "iva", "dora"])
    expect(await second(await tokenOf(name), work)).toEqual({ status: "not_found" });
  // DAN-1684: a version this code cannot print is refused, never printed as another one.
  for (const version of [0, 4]) {
    await printedUnder(version);
    await expect(read(await tokenOf("ana"), work)).rejects.toThrow("print version: not known");
  }
});

it("reads the print version of the submission for the package of a class (DAN-1684)", async () => {
  await prepareClassWork();
  expect(await stylesFor("vesna")).toEqual([]);
  await change(null, "apa", "3 hours");
  await submitClassWork();
  // Recorded before the version was: null in the table, read as version 1.
  for (const [recorded, read] of [
    [null, 1],
    [2, 2],
    [0, null],
  ] as const) {
    await printedUnder(recorded);
    expect(await stylesFor("vesna")).toMatchObject([{ citationStyle: "apa", printVersion: read }]);
  }
});
