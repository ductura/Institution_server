import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPendingSummaryReader, createWithActor } from "../../server/database/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";
import {
  inOneTransaction,
  insertWorld,
  newWorld,
  removeWorld,
  submitWork,
  useLabels,
} from "./work-ref-fixture.ts";

// ARH-S8c-3c: what waits for a teacher whose assignment is graded anonymously, on the real
// functions and as the runtime role. All data is random and synthetic.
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
const read = createPendingSummaryReader(createWithActor(app));

async function summaryOf(token: string) {
  const answer = await read(token);
  if (answer.status !== "ok") throw new Error(`the read ended with ${answer.status}`);
  return answer;
}

const as = (token: string, statement: string, values: readonly unknown[]) =>
  inOneTransaction(admin, async (client) => {
    await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [token]);
    await client.query(statement, [...values]);
  });

beforeAll(async () => {
  await insertWorld(admin, world, scenes);
  await as(teacher.token, "SELECT collaboration.set_anonymous_grading($1::uuid, true)", [
    hidden.assignment,
  ]);
  for (const { document } of scenes) {
    await as(student.token, "SELECT * FROM collaboration.create_work_message($1, $2)", [
      document,
      "Izmišljeno pitanje?",
    ]);
  }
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

describe("what waits for a teacher of an anonymously graded assignment", () => {
  it("a withheld work has a label, no name and no time, and comes last", async () => {
    const { summary, withheld } = await summaryOf(teacher.token);
    expect(withheld).toBe(true);
    const { works, questions } = summary;
    expect([works.total, questions.total]).toEqual([2, 2]);
    expect(works.items.map((item) => item.assignmentId)).toEqual([
      open.assignment,
      hidden.assignment,
    ]);
    expect(questions.items.map((item) => item.assignmentId)).toEqual([
      open.assignment,
      hidden.assignment,
    ]);
    const [work, question] = [works.items[1]!, questions.items[1]!];
    expect(work).toMatchObject({ student: null, submittedAt: null, afterDeadline: null });
    expect(question).toMatchObject({ student: null, waitingSince: null });
    // One label for one work in both lists, and the real id in neither.
    expect(question.documentId).toBe(work.documentId);
    expect(JSON.stringify(summary)).not.toContain(hidden.document);
  });

  it("a work of an open assignment keeps its id and times", async () => {
    const { works, questions } = (await summaryOf(teacher.token)).summary;
    expect(works.items[0]).toMatchObject({
      documentId: open.document,
      submittedAt: expect.any(String) as unknown,
      afterDeadline: false,
    });
    expect(questions.items[0]).toMatchObject({
      documentId: open.document,
      waitingSince: expect.any(String) as unknown,
    });
  });

  it("nothing waits for a student", async () => {
    const answer = await read(student.token);
    if (answer.status === "ok") {
      expect([answer.summary.works.total, answer.summary.questions.total]).toEqual([0, 0]);
      expect(answer.withheld).toBe(false);
    } else {
      expect(answer.status).toBe("forbidden");
    }
  });

  it("the ids and times stay while the labels are not in use yet", async () => {
    await useLabels(admin, false);
    try {
      const { summary, withheld } = await summaryOf(teacher.token);
      expect(withheld).toBe(false);
      expect(summary.works.items.map((item) => item.documentId).sort()).toEqual(
        [hidden.document, open.document].sort(),
      );
      expect(summary.works.items.every((item) => item.submittedAt !== null)).toBe(true);
    } finally {
      await useLabels(admin, true);
    }
  });
});
