import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor } from "../../server/database/index.ts";
import { readAssignmentFollowUp, readAssignmentOverview } from "../../server/institution/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";
import {
  inOneTransaction,
  insertWorld,
  newWorld,
  removeWorld,
  submitWork,
  useLabels,
} from "./work-ref-fixture.ts";

// ARH-S8c-3c: the overview and the follow-up of an assignment as its teacher is shown them, on the
// real functions and as the runtime role. All data is random and synthetic.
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

const READERS = [
  ["overview", readAssignmentOverview],
  ["follow-up", readAssignmentFollowUp],
] as const;
type Reader = (typeof READERS)[number][1];

/** The one row of the assignment, and whether it is withheld. */
async function only(read: Reader, assignment: string) {
  const answer = await read(teacher.token, withActor, assignment);
  if (answer.kind !== "ok") throw new Error(`the read ended with ${answer.kind}`);
  expect(answer.students).toHaveLength(1);
  return { row: answer.students[0]!, withheld: answer.withheld };
}

beforeAll(async () => {
  await insertWorld(admin, world, scenes);
  await inOneTransaction(admin, async (client) => {
    await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [
      teacher.token,
    ]);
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

describe("the lists of an assignment shown to a teacher", () => {
  it("the overview of a hidden assignment has a label and no name, group or time", async () => {
    const { row, withheld } = await only(readAssignmentOverview, hidden.assignment);
    expect(withheld).toBe(true);
    expect(row.studentId).not.toBe(student.id);
    expect(row).toMatchObject({
      givenName: null,
      familyName: null,
      groupName: null,
      submitted: true,
      requestedMinute: null,
      afterDeadline: null,
    });
  });

  it("the follow-up of a hidden assignment has a label and no notice or time", async () => {
    const { row, withheld } = await only(readAssignmentFollowUp, hidden.assignment);
    expect(withheld).toBe(true);
    expect(row).toEqual({
      studentId: expect.any(String) as unknown,
      withheld: true,
      revisionState: null,
      openRevisionCount: 0,
    });
    // Both lists write one label for one student, or they could not be read together.
    const overview = await only(readAssignmentOverview, hidden.assignment);
    expect(row.studentId).toBe(overview.row.studentId);
    expect(row.studentId).not.toBe(student.id);
  });

  it.each(READERS)("%s of an open assignment names the student", async (_, read) => {
    const { row, withheld } = await only(read, open.assignment);
    expect(withheld).toBe(false);
    expect(row.studentId).toBe(student.id);
    expect(row).not.toHaveProperty("withheld");
  });

  it.each(READERS)("%s shows a student nothing", async (_, read) => {
    expect(await read(student.token, withActor, hidden.assignment)).toEqual({
      kind: "ok",
      students: [],
      withheld: false,
    });
  });

  it.each(READERS)("%s keeps the id while the labels are not in use yet", async (_, read) => {
    await useLabels(admin, false);
    try {
      const { row, withheld } = await only(read, hidden.assignment);
      expect(withheld).toBe(false);
      expect(row.studentId).toBe(student.id);
    } finally {
      await useLabels(admin, true);
    }
  });
});
