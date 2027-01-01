// R-94 over the real database: the hash the export keeps is the one the route finds, so the text the
// PDF reader hands out and the submission in the evidence are one. Invented people and texts only.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createWorkFiles, type WithActor } from "../../database/index.ts";
import { readPdfSource } from "./read-source.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const TEXT = "Prvi odlomak.";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

let db: TestDatabase;
beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  for (const file of ["institution", "mentorship", "work-reach", "citation-style"])
    await db.exec(readFileSync(new URL(`${file}.inc`, FIXTURES), "utf8"));
  await db.exec(`SELECT pg_temp.add_work('ana', 'fak_a', 'z1');
    SELECT pg_temp.tick();
    SET LOCAL ROLE ductus_evidence;
    INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body, content_hash, created_at)
    SELECT document_id, institution_id, 1, '${TEXT}', content_hash, now() FROM evidence.document_revision
     WHERE revision = 1 AND document_id = (SELECT val FROM ref WHERE name = 'doc_ana');
    RESET ROLE;`);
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
const one = async (sql: string, args: unknown[] = []) =>
  (await db.query<{ value: string }>(sql, args)).rows[0]!.value;
const token = (name: string) => one("SELECT token AS value FROM tok WHERE name = $1", [name]);
const val = (name: string) => one("SELECT val AS value FROM ref WHERE name = $1", [name]);

it("finds the PDF issued from the submission until the student withdraws it", async () => {
  const files = createWorkFiles(withActor);
  const work = await val("doc_ana");
  const [student, teacher, stranger] = [
    await token("ana"),
    await token("vesna"),
    await token("nina"),
  ];
  await db.exec(`SELECT pg_temp.submit('ana', 1, '2 hours');
    ALTER TABLE evidence.submission_request DISABLE TRIGGER USER;
    UPDATE evidence.submission_request SET rules_source = 'click' WHERE rules_source IS NULL;
    ALTER TABLE evidence.submission_request ENABLE TRIGGER USER;`);

  const source = await readPdfSource(withActor)(student, await val("z1"), work);
  if (source.status !== "found") throw new Error(source.status);
  expect(source.kind).toBe("submitted");
  await files.issued(student, work, source.hash ?? sha(source.body), sha("izmišljeni PDF"));

  for (const reader of [student, teacher]) {
    expect(await files.find(reader, work, sha("izmišljeni PDF"))).toEqual({
      status: "ok",
      revision: 1,
    });
    expect(await files.find(reader, work, sha("druga datoteka"))).toEqual({
      status: "not_found",
      reason: "other_file",
    });
  }
  expect(await files.find(stranger, work, sha("izmišljeni PDF"))).toEqual({ status: "not_found" });
  await files.issued(stranger, work, sha(TEXT), sha("tuđi PDF"));
  expect(await one("SELECT count(*)::text AS value FROM evidence.issued_work_file")).toBe("1");

  await db.exec("SELECT pg_temp.withdraw('ana')");
  expect(await files.find(teacher, work, sha("izmišljeni PDF"))).toMatchObject({
    reason: "other_file",
  });
});
