import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";
import { insertWorld, newWorld, removeWorld, submitWork, useLabels } from "./work-ref-fixture.ts";

// ARH-S8c-3b: a teacher reads a work while another transaction turns anonymous grading on or
// reveals it. A reading that began first ends under the state it began with and the change waits;
// a reading that came second waits and then sees the new state. A reading waits a limited time and
// gives up with 55P03, and readings do not wait for each other. pgTAP runs in one connection and
// cannot show any of this. Every institution, person, course and token is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(ADMIN_URL, "this test deletes the rows it wrote");
const APP_URL = process.env.APP_DATABASE_URL ?? "";

const world = newWorld();
const { teacher, scene } = world;

/** One assignment with one work for each test, so that no test depends on another. */
const scenes = {
  readThenOn: scene("read-then-on"),
  onThenRead: scene("on-then-read"),
  readThenOff: scene("read-then-off"),
  offThenRead: scene("off-then-read"),
  timeout: scene("timeout"),
  together: scene("together"),
  rows: scene("rows"),
  switchedOff: scene("switched-off"),
  submitted: scene("submitted"),
};
const all = Object.values(scenes);

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 3 });
const app = new pg.Pool({ connectionString: APP_URL, max: 3 });

const pidOf = async (client: pg.PoolClient) =>
  (await client.query<{ pid: number }>("SELECT pg_catalog.pg_backend_pid() AS pid")).rows[0]!.pid;

/** Waits until the backend `pid` is blocked on a lock; fails after 10 s. */
async function waitUntilBlocked(pid: number): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    const { rows } = await admin.query<{ waiting: boolean }>(
      "SELECT coalesce(wait_event_type = 'Lock', false) AS waiting FROM pg_catalog.pg_stat_activity WHERE pid = $1",
      [pid],
    );
    if (rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`backend ${pid} never waited on a lock`);
}

const setHidden = (client: pg.PoolClient, assignment: string, on: boolean) =>
  client.query("SELECT collaboration.set_anonymous_grading($1::uuid, $2)", [assignment, on]);

const reveal = (client: pg.PoolClient, assignment: string) =>
  client.query("SELECT collaboration.reveal_anonymous_grading($1::uuid)", [assignment]);

type Shown = { readonly document_id: string; readonly shown_id: string };

const resolve = async (client: pg.PoolClient, ref: string) =>
  (await client.query<Shown>("SELECT * FROM collaboration.resolve_work_ref($1)", [ref])).rows[0]!;

/** The label the teacher sees for the work, read in the caller's transaction. */
const labelOf = async (client: pg.PoolClient, document: string) =>
  (
    await client.query<Shown>("SELECT * FROM collaboration.shown_work_refs(ARRAY[$1]::text[])", [
      document,
    ])
  ).rows[0]!.shown_id;

const resolveSubmission = async (client: pg.PoolClient, document: string, ref: string) =>
  (
    await client.query<{ id: string }>(
      "SELECT collaboration.resolve_submission_ref($1, $2) AS id",
      [document, ref],
    )
  ).rows[0]!.id;

/** The permanent id of the one submission of the assignment. */
const submissionOf = async (assignment: string) =>
  (
    await admin.query<{ id: string }>(
      "SELECT id FROM evidence.submission WHERE assignment_id = $1",
      [assignment],
    )
  ).rows[0]!.id;

/** Open transactions of the teacher, one connection each, rolled back at the end if still open. */
async function asTeacher(
  count: number,
  run: (clients: readonly pg.PoolClient[]) => Promise<void>,
): Promise<void> {
  const clients: pg.PoolClient[] = [];
  try {
    for (let i = 0; i < count; i++) clients.push(await app.connect());
    for (const client of clients) await begin(client);
    await run(clients);
  } finally {
    await Promise.allSettled(clients.map((client) => client.query("ROLLBACK")));
    for (const client of clients) client.release();
  }
}

async function begin(client: pg.PoolClient): Promise<void> {
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [
    teacher.token,
  ]);
}

/** Starts `statement`, waits until it is blocked, ends `holder` and gives the answer. */
async function afterWaitingFor<T>(
  holder: pg.PoolClient,
  waiter: pg.PoolClient,
  statement: () => Promise<T>,
): Promise<T> {
  const pid = await pidOf(waiter);
  const answer = statement();
  answer.catch(() => undefined);
  await waitUntilBlocked(pid);
  await holder.query("COMMIT");
  return answer;
}

beforeAll(async () => {
  await insertWorld(admin, world, all);
  await useLabels(admin, true);
});

afterAll(async () => {
  try {
    await useLabels(admin, false);
    await removeWorld(admin, world, all);
  } finally {
    await Promise.all([app.end(), admin.end()]);
  }
});

describe("a reading of a work and the turning on of anonymous grading", () => {
  it("the turning on waits for a reading that began first", async () => {
    const { assignment, document } = scenes.readThenOn;
    await asTeacher(2, async ([reading, changing]) => {
      expect(await resolve(reading!, document)).toEqual({
        document_id: document,
        shown_id: document,
      });
      await afterWaitingFor(reading!, changing!, () => setHidden(changing!, assignment, true));
      await changing!.query("COMMIT");
      await begin(reading!);
      expect((await resolve(reading!, document)).document_id).not.toBe(document);
    });
  });

  it("a reading that came second waits and no longer finds the work by its id", async () => {
    const { assignment, document } = scenes.onThenRead;
    await asTeacher(2, async ([reading, changing]) => {
      await setHidden(changing!, assignment, true);
      const found = await afterWaitingFor(changing!, reading!, () => resolve(reading!, document));
      expect(found.document_id).not.toBe(document);
      expect(found.shown_id).toBe(document);
    });
  });
});

describe("a reading of a hidden work and the turning off", () => {
  it("the turning off waits for a reading that began first", async () => {
    const { assignment, document } = scenes.readThenOff;
    await asTeacher(2, async ([reading, changing]) => {
      await setHidden(changing!, assignment, true);
      await changing!.query("COMMIT");
      await begin(changing!);
      const label = await labelOf(reading!, document);
      expect(label).not.toBe(document);
      expect(await resolve(reading!, label)).toEqual({ document_id: document, shown_id: label });
      await afterWaitingFor(reading!, changing!, () => setHidden(changing!, assignment, false));
    });
  });

  it("a reading that came second waits and finds the work by its id again", async () => {
    const { assignment, document } = scenes.offThenRead;
    await asTeacher(2, async ([reading, changing]) => {
      await setHidden(changing!, assignment, true);
      await changing!.query("COMMIT");
      await begin(changing!);
      await setHidden(changing!, assignment, false);
      const found = await afterWaitingFor(changing!, reading!, () => resolve(reading!, document));
      expect(found).toEqual({ document_id: document, shown_id: document });
    });
  });
});

describe("a write that names a submission and the reveal", () => {
  it("a label is the submission until the reveal and for a write that waited for it, the id only after it", async () => {
    const { assignment, document } = scenes.submitted;
    await asTeacher(1, async ([changing]) => {
      await setHidden(changing!, assignment, true);
      await changing!.query("COMMIT");
    });
    await submitWork(admin, world, scenes.submitted);
    const submission = await submissionOf(assignment);
    await asTeacher(1, async ([grading]) => {
      await grading!.query(
        "SELECT id FROM collaboration.publish_assessment($1, 0, '[]', 'Izmišljeno obrazloženje.')",
        [document],
      );
      await grading!.query("SELECT collaboration.put_work_grade($1, '4', NULL, true)", [document]);
      await grading!.query("COMMIT");
    });
    await asTeacher(2, async ([writing, changing]) => {
      const { rows } = await writing!.query<{ shown_id: string }>(
        "SELECT shown_id FROM collaboration.shown_submission_refs($1::uuid, ARRAY[$2]::uuid[])",
        [assignment, submission],
      );
      const label = rows[0]!.shown_id;
      expect(label).not.toBe(submission);
      expect(await resolveSubmission(writing!, document, label)).toBe(submission);
      expect(await resolveSubmission(writing!, document, submission)).not.toBe(submission);
      await afterWaitingFor(writing!, changing!, () => reveal(changing!, assignment));
      await begin(writing!);
      const found = await afterWaitingFor(changing!, writing!, () =>
        resolveSubmission(writing!, document, label),
      );
      expect(found).toBe(submission);
      expect(await resolveSubmission(writing!, document, submission)).toBe(submission);
    });
  });
});

describe("before the labels are switched on", () => {
  it("a reading keeps the id and nobody waits", async () => {
    const { assignment, document } = scenes.switchedOff;
    await useLabels(admin, false);
    try {
      await asTeacher(2, async ([reading, changing]) => {
        const same = { document_id: document, shown_id: document };
        expect(await resolve(reading!, document)).toEqual(same);
        // The reading is still open: were it holding the lock, this would end with a timeout.
        await changing!.query("SET LOCAL lock_timeout = '2s'");
        await setHidden(changing!, assignment, true);
        expect(await resolve(reading!, document)).toEqual(same);
        await changing!.query("COMMIT");
        expect(await resolve(reading!, document)).toEqual(same);
      });
    } finally {
      await useLabels(admin, true);
    }
  });
});

describe("waiting", () => {
  it("a reading gives up after the time limit and can be repeated", async () => {
    const { assignment, document } = scenes.timeout;
    await asTeacher(2, async ([reading, changing]) => {
      await setHidden(changing!, assignment, true);
      await expect(resolve(reading!, document)).rejects.toMatchObject({ code: "55P03" });
      await reading!.query("ROLLBACK");
      await changing!.query("COMMIT");
      await begin(reading!);
      expect((await resolve(reading!, document)).shown_id).toBe(document);
    });
  });

  it("two readings do not wait for each other", async () => {
    const { document } = scenes.together;
    await asTeacher(2, async ([one, other]) => {
      await resolve(one!, document);
      expect((await resolve(other!, document)).document_id).toBe(document);
    });
  });

  it("a writing that holds the lock can lock its rows while the change waits", async () => {
    const { assignment, document } = scenes.rows;
    await asTeacher(1, async ([changing]) => {
      const writing = await admin.connect();
      try {
        await writing.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await writing.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [
          teacher.token,
        ]);
        await resolve(writing, document);
        const pid = await pidOf(changing!);
        const change = setHidden(changing!, assignment, true);
        change.catch(() => undefined);
        await waitUntilBlocked(pid);
        // The change takes the lock before any row, so these rows are free: no deadlock.
        await writing.query(
          "SELECT 1 FROM institution.assignment WHERE id = $1 FOR NO KEY UPDATE",
          [assignment],
        );
        await writing.query("SELECT 1 FROM evidence.document WHERE id = $1 FOR UPDATE", [document]);
        await writing.query("COMMIT");
        await change;
        await changing!.query("COMMIT");
      } finally {
        await writing.query("ROLLBACK").catch(() => undefined);
        writing.release();
      }
    });
  });
});
