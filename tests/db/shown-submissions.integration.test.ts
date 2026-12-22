import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type AssignmentSubmission,
  createShownSubmissionsReader,
  createWithActor,
} from "../../server/database/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";
import {
  inOneTransaction,
  insertWorld,
  newWorld,
  removeWorld,
  submitWork,
  useLabels,
} from "./work-ref-fixture.ts";

// ARH-S8c-3c: the submissions as their teacher is shown them, on the real functions and as the
// runtime role. An assignment that hides the names answers with labels and without a time; one that
// does not, asked for in the same call, answers as before. All data is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(ADMIN_URL, "this test deletes the rows it wrote");

const world = newWorld();
const { teacher, student, scene } = world;
const hidden = scene("hidden");
const waiting = scene("waiting");
const open = scene("open");
const scenes = [hidden, waiting, open];

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL ?? "", max: 2 });
const read = createShownSubmissionsReader(createWithActor(app));

const asTeacher = (statement: string, values: readonly unknown[]) =>
  inOneTransaction(admin, async (client) => {
    await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [
      teacher.token,
    ]);
    await client.query(statement, [...values]);
  });

async function readOk(assignments: readonly string[], token = teacher.token) {
  const outcome = await read(token, assignments);
  if (outcome.status !== "ok") throw new Error(`the read ended with ${JSON.stringify(outcome)}`);
  return outcome;
}

/** The one submission of the scene's assignment. */
async function only(assignment: string): Promise<AssignmentSubmission> {
  const list = (await readOk([assignment])).submissions.get(assignment) ?? [];
  expect(list).toHaveLength(1);
  return list[0]!;
}

const asNamed = (document: string) => ({
  studentId: student.id,
  documentId: document,
  submitted: true,
  revision: 1,
  requestedMinute: expect.stringMatching(/:00\.000Z$/u) as unknown,
  afterDeadline: false,
});

beforeAll(async () => {
  await insertWorld(admin, world, scenes);
  for (const { assignment } of [hidden, waiting]) {
    await asTeacher("SELECT collaboration.set_anonymous_grading($1::uuid, true)", [assignment]);
  }
  for (const submitted of [hidden, open]) await submitWork(admin, world, submitted);
  await useLabels(admin, true);
});

afterAll(async () => {
  try {
    await useLabels(admin, false);
    await removeWorld(admin, world, scenes);
  } finally {
    await Promise.all([app.end(), admin.end()]);
  }
});

describe("the submissions shown to a teacher", () => {
  it("one call answers each assignment in its own form", async () => {
    const { submissions, withheld } = await readOk([
      open.assignment,
      hidden.assignment,
      waiting.assignment,
    ]);
    expect([...withheld].toSorted()).toEqual([hidden.assignment, waiting.assignment].toSorted());
    expect(submissions.get(open.assignment)).toEqual([asNamed(open.document)]);
    const none = { requestedMinute: null, afterDeadline: null };
    expect(submissions.get(hidden.assignment)).toEqual([
      expect.objectContaining({ submitted: true, revision: 1, ...none }),
    ]);
    // The work is begun, so it has a label although nothing is submitted.
    expect(submissions.get(waiting.assignment)).toEqual([
      expect.objectContaining({
        documentId: expect.any(String) as unknown,
        submitted: false,
        revision: null,
        ...none,
      }),
    ]);
    const text = JSON.stringify([hidden, waiting].map((s) => submissions.get(s.assignment)));
    for (const real of [student.id, hidden.document, waiting.document]) {
      expect(text).not.toContain(real);
    }
  });

  it("the labels lead back to the student and the work", async () => {
    const shown = await only(hidden.assignment);
    await inOneTransaction(admin, async (client) => {
      await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [
        teacher.token,
      ]);
      const { rows } = await client.query(
        `SELECT (SELECT document_id FROM collaboration.resolve_work_ref($1)) AS document,
                (SELECT student_id::text FROM collaboration.resolve_student_ref($2::uuid, $3::uuid)) AS student`,
        [shown.documentId, hidden.assignment, shown.studentId],
      );
      expect(rows).toEqual([{ document: hidden.document, student: student.id }]);
    });
  });

  it("a student is shown no submissions and no assignment is named as withheld", async () => {
    const { submissions, withheld } = await readOk([hidden.assignment], student.token);
    expect(submissions).toEqual(new Map([[hidden.assignment, []]]));
    expect(withheld.size).toBe(0);
  });

  it("while the labels are not in use yet the answer is the one before", async () => {
    await useLabels(admin, false);
    try {
      expect(await only(hidden.assignment)).toEqual(asNamed(hidden.document));
    } finally {
      await useLabels(admin, true);
    }
  });

  it("after the names are revealed the answer names the student and the work", async () => {
    // Revealing waits for every submission to be graded; this assignment has none yet.
    await asTeacher("SELECT collaboration.reveal_anonymous_grading($1::uuid)", [
      waiting.assignment,
    ]);
    const { withheld } = await readOk([waiting.assignment]);
    expect(withheld.size).toBe(0);
    expect(await only(waiting.assignment)).toEqual({
      ...asNamed(waiting.document),
      submitted: false,
      revision: null,
      requestedMinute: null,
      afterDeadline: null,
    });
  });
});
