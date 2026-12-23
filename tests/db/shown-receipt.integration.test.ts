import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createMySubmissionStateReader,
  createSubmissionWithdrawals,
  createTeacherDeclarationReader,
  createWithActor,
} from "../../server/database/index.ts";
import { readAssignmentOverview, readTeacherSubmission } from "../../server/institution/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";
import {
  inOneTransaction,
  insertWorld,
  newWorld,
  removeWorld,
  submitWork,
  useLabels,
} from "./work-ref-fixture.ts";

// ARH-S8c-3g: the receipt, the declaration and the history of one student as the teacher of the
// assignment is shown them, on the real functions and as the runtime role. The receipt PDF reads
// through readTeacherSubmission as well. All data is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(ADMIN_URL, "this test deletes the rows it wrote");

const world = newWorld();
const { teacher, student, scene } = world;
const hidden = scene("hidden");
const open = scene("open");
const scenes = [hidden, open];

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL ?? "", max: 2 });
const withActor = createWithActor(app);
const states = createMySubmissionStateReader(withActor);
const declarations = createTeacherDeclarationReader(withActor);
const { teacherHistory } = createSubmissionWithdrawals(withActor);

/** The student as the teacher is shown them in the overview. */
async function shownStudent(assignment: string): Promise<string> {
  const answer = await readAssignmentOverview(teacher.token, withActor, assignment);
  if (answer.kind !== "ok") throw new Error(`the read ended with ${answer.kind}`);
  return answer.students[0]!.studentId;
}

const asTeacher = (run: (client: pg.PoolClient) => Promise<void>) =>
  inOneTransaction(admin, async (client) => {
    await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [
      teacher.token,
    ]);
    await run(client);
  });

beforeAll(async () => {
  await insertWorld(admin, world, scenes);
  await asTeacher(async (client) => {
    await client.query("SELECT collaboration.set_anonymous_grading($1::uuid, true)", [
      hidden.assignment,
    ]);
  });
  for (const submitted of scenes) await submitWork(admin, world, submitted);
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

describe("one student's submission shown to a teacher", () => {
  it("answers the label of a hidden assignment, and says that the names are withheld", async () => {
    const label = await shownStudent(hidden.assignment);
    expect(label).not.toBe(student.id);
    const { assignment } = hidden;

    const submission = await readTeacherSubmission(states, teacher.token, assignment, label);
    expect(submission).toEqual({
      status: 200,
      withheld: true,
      body: { state: "zadrzano_ceka", revision: 1 },
    });
    expect(await declarations(teacher.token, assignment, label)).toMatchObject({
      status: "ok",
      withheld: true,
      body: { state: "none" },
    });
    const history = await teacherHistory(teacher.token, assignment, label);
    expect(history).toMatchObject({ status: "read", withheld: true });
  });

  it("answers the real id of a hidden assignment like an unknown one", async () => {
    const { assignment } = hidden;
    for (const id of [student.id, crypto.randomUUID()]) {
      expect(await readTeacherSubmission(states, teacher.token, assignment, id)).toEqual({
        status: 404,
      });
      expect(await declarations(teacher.token, assignment, id)).toEqual({ status: "not_found" });
      expect(await teacherHistory(teacher.token, assignment, id)).toEqual({ status: "not_found" });
    }
  });

  it("answers the real id of an open assignment in full", async () => {
    const { assignment } = open;
    const submission = await readTeacherSubmission(states, teacher.token, assignment, student.id);
    expect(submission).toMatchObject({ status: 200, body: { state: "ceka" } });
    expect(submission).not.toHaveProperty("withheld");
    expect(await declarations(teacher.token, assignment, student.id)).toMatchObject({
      status: "ok",
      withheld: false,
    });
    expect(await teacherHistory(teacher.token, assignment, student.id)).toMatchObject({
      status: "read",
      withheld: false,
    });
  });

  // Last: the names cannot be hidden again.
  it("answers the real id and the old label in full after the names are revealed", async () => {
    const { assignment, document } = hidden;
    const label = await shownStudent(assignment);
    await asTeacher(async (client) => {
      await client.query("SELECT collaboration.publish_assessment($1, 0, '[]', 'Izmišljeno.')", [
        document,
      ]);
      await client.query("SELECT collaboration.put_work_grade($1, '4', NULL, true)", [document]);
      await client.query("SELECT collaboration.reveal_anonymous_grading($1::uuid)", [assignment]);
    });
    expect(await shownStudent(assignment)).toBe(student.id);
    for (const id of [student.id, label]) {
      const submission = await readTeacherSubmission(states, teacher.token, assignment, id);
      expect(submission).toMatchObject({ status: 200, body: { state: "ceka" } });
      expect(submission).not.toHaveProperty("withheld");
      expect(await declarations(teacher.token, assignment, id)).toMatchObject({ withheld: false });
      expect(await teacherHistory(teacher.token, assignment, id)).toMatchObject({
        status: "read",
        withheld: false,
      });
    }
  });
});
