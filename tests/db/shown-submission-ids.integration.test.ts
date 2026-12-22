import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor } from "../../server/database/index.ts";
import { createReturnsForRevision } from "../../server/database/return-for-revision/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";
import {
  inOneTransaction,
  insertWorld,
  newWorld,
  removeWorld,
  submitWork,
  useLabels,
} from "./work-ref-fixture.ts";

// ARH-S8c-3c: the submissions of the works a teacher selected, asked and answered with the ids that
// teacher is shown, on the real functions and as the runtime role. All data is random and synthetic.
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
const { readSubmissions } = createReturnsForRevision(createWithActor(app));
let label = "";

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
  const { rows } = await admin.query<{ label: string }>(
    "SELECT label::text FROM collaboration.anonymous_work_label WHERE document_id = $1",
    [hidden.document],
  );
  expect(rows).toHaveLength(1);
  label = rows[0]!.label;
});

afterAll(async () => {
  try {
    await useLabels(admin, false);
    await removeWorld(admin, world, scenes);
  } finally {
    await Promise.all([app.end(), admin.end()]);
  }
});

const ready = (documentId: string) => ({
  status: "ready",
  items: [{ documentId, submissionId: expect.any(String) as unknown, revision: 1 }],
});

describe("the submissions of selected works", () => {
  it("answers the label it was asked with", async () => {
    expect(await readSubmissions(teacher.token, hidden.assignment, [label])).toEqual(ready(label));
  });

  it("answers the id of a work of an open assignment", async () => {
    expect(await readSubmissions(teacher.token, open.assignment, [open.document])).toEqual(
      ready(open.document),
    );
  });

  it("refuses the id behind a label as it refuses an unknown one", async () => {
    const unknown = await readSubmissions(teacher.token, hidden.assignment, ["no-such-work"]);
    expect(unknown).toEqual({ status: "not_found" });
    expect(await readSubmissions(teacher.token, hidden.assignment, [hidden.document])).toEqual(
      unknown,
    );
  });

  it("refuses the label to a student and in another assignment", async () => {
    expect(await readSubmissions(student.token, hidden.assignment, [label])).toEqual({
      status: "not_found",
    });
    expect(await readSubmissions(teacher.token, open.assignment, [label])).toEqual({
      status: "not_found",
    });
  });

  it("keeps the id while the labels are not in use yet", async () => {
    await useLabels(admin, false);
    try {
      expect(await readSubmissions(teacher.token, hidden.assignment, [hidden.document])).toEqual(
        ready(hidden.document),
      );
    } finally {
      await useLabels(admin, true);
    }
  });
});
