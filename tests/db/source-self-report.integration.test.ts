// R-146: a self-report of an omitted source over real connections and committed transactions: before
// the submission it leaves nothing, after it a new note with its own later time, and the submitted
// version stays as it was. Two presses with one key write one. Every row is random and invented.
import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import {
  createTeacherSubmissionNotesReader,
  createWithActor,
} from "../../server/database/index.ts";
import { createStudentNotes } from "../../server/institution/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";
import { insertWorld, newWorld, removeWorld, submitWork } from "./work-ref-fixture.ts";

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(ADMIN_URL, "this test deletes the rows it wrote");

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL, max: 4 });
const withActor = createWithActor(app);
const notes = createStudentNotes(withActor);
const readAsTeacher = createTeacherSubmissionNotesReader(withActor);

const world = newWorld();
const scene = world.scene("samoprijava");
// Another course of its own institution: its student and teacher have no relation to the work.
const elsewhere = newWorld();
const foreign = elsewhere.scene("tudi");
const body = { assignmentId: scene.assignment, text: "Izostavljen je izvor iz drugog poglavlja." };

beforeAll(async () => {
  await insertWorld(admin, world, [scene]);
  await insertWorld(admin, elsewhere, [foreign]);
});

afterAll(async () => {
  try {
    await app.end();
    await removeWorld(admin, world, [scene]);
    await removeWorld(admin, elsewhere, [foreign]);
  } finally {
    await admin.end();
  }
});

/** Everything that was submitted, as the database keeps it. */
async function submitted(): Promise<unknown> {
  const { rows } = await admin.query(
    `SELECT to_jsonb(s) AS submission, to_jsonb(q) AS request, to_jsonb(d) AS document,
            (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.revision)
               FROM evidence.document_revision r WHERE r.document_id = d.id) AS revisions
       FROM evidence.submission s
       JOIN evidence.submission_request q ON q.id = s.submission_request_id
       JOIN evidence.document d ON d.id = q.document_id
      WHERE s.assignment_id = $1`,
    [scene.assignment],
  );
  expect(rows).toHaveLength(1);
  return rows[0];
}

it("leaves nothing for the teacher before the submission, and a later record after it", async () => {
  const { student, teacher } = world;
  const seen = () => readAsTeacher(teacher.token, scene.assignment, student.id);
  const requestKey = randomUUID();

  expect(await notes.report(student.token, { ...body, requestKey })).toEqual({
    status: "work_not_submitted",
  });
  expect(await seen()).toEqual({ status: "ok", body: { notes: [] } });

  await submitWork(admin, world, scene);
  const before = await submitted();
  const { rows } = await admin.query<{ recorded: Date }>(
    "SELECT recorded_at AS recorded FROM evidence.submission WHERE assignment_id = $1",
    [scene.assignment],
  );

  // The refused press used up no key, so the same one records it now.
  const [first, again] = await Promise.all([
    notes.report(student.token, { ...body, requestKey }),
    notes.report(student.token, { ...body, requestKey }),
  ]);
  if (first.status !== "added") throw new Error(`not recorded: ${first.status}`);
  expect(again).toEqual(first);
  expect(first.note).toMatchObject({ text: body.text, selfReport: { revision: 1 } });
  expect(Date.parse(first.note.createdAt)).toBeGreaterThan(rows[0]!.recorded.getTime());
  expect(await notes.report(student.token, { ...body, text: "Drugi izvor.", requestKey })).toEqual({
    status: "conflict",
  });

  const plain = await notes.add(student.token, { ...body, text: "Obična napomena." });
  if (plain.status !== "added") throw new Error(`not added: ${plain.status}`);
  expect(plain.note).not.toHaveProperty("selfReport");
  const both = [first.note, plain.note];
  expect(await seen()).toEqual({ status: "ok", body: { notes: both } });
  expect(await notes.read(student.token, scene.assignment)).toEqual({
    status: "read",
    notes: both,
  });
  expect(await submitted()).toEqual(before);
});

it("neither records nor shows anything to a student or a teacher of another course", async () => {
  for (const { token } of [elsewhere.student, elsewhere.teacher, world.teacher])
    expect(await notes.report(token, body)).toEqual({ status: "not_found" });
  for (const { token } of [elsewhere.student, elsewhere.teacher, world.student])
    expect(await readAsTeacher(token, scene.assignment, world.student.id)).toEqual({
      status: "not_found",
    });
  expect(await notes.report("A".repeat(43), body)).toEqual({ status: "unauthorized" });
});
