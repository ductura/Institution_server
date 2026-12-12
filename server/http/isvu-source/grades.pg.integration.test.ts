// NF-N-ISVU-OCJ-SRV on real PostgreSQL: the teacher's grade export to the
// trial ISVU source over app.isvu_grade_export_preview / _confirm
// (20261223030000). Personas of db/main/tests/fixtures/institution.inc
// (fak-a: Vesna teacher of K1, Marko teacher of K2, Iva administrator, Ana and
// Dora students of K1, Boris in no course; fak-b: Petra teacher of K3). The
// source is a test port that lists Ana and Dora for the invented key SYN-K1
// and checks the teacher's confirmation exactly as the synthetic adapter does.
// Every person, course, key and grade is invented.
import { readFileSync } from "node:fs";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import { createIsvuGradeExports, type WithActor } from "../../database/index.ts";
import {
  gradeBatchSha256,
  isGradeConfirmation,
  type IsvuGradeRow,
  type IsvuPort,
} from "../../external/isvu/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createGradePreviews, createIsvuGradeRoutes, type GradePreviews } from "./grades.ts";

const ORIGIN = "https://ductura.example.invalid";
const institution = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);

type Db = Awaited<ReturnType<typeof createTestDatabase>>;
let db: Db;
let running: Running;
let previews: GradePreviews;
let sourceOn = true;
const tokens = new Map<string, string>();
const ids = new Map<string, string>();
const identifiers = new Map<string, string>();
const sent: { key: string; rows: readonly IsvuGradeRow[] }[] = [];
const slugs: (string | null)[] = [];
let refuseNext = false;

const port: IsvuPort = {
  mode: "mock",
  listCourses: async () => [],
  listEnrolled: async (key) =>
    key === "SYN-K1"
      ? ["ana", "dora"].map((name) => ({
          identifier: identifiers.get(name)!,
          givenName: "Izmišljeno",
          familyName: "Ime",
        }))
      : null,
  submitGrades: async (key, batch, confirmation) => {
    if (
      !isGradeConfirmation(confirmation) ||
      confirmation.sourceCourseKey !== key ||
      confirmation.batchSha256 !== gradeBatchSha256(batch)
    ) {
      return { ok: false, reason: "no_confirmation" };
    }
    if (refuseNext) {
      refuseNext = false;
      return { ok: false, reason: "not_enrolled" };
    }
    sent.push({ key, rows: batch.map((r) => ({ ...r })) });
    return { ok: true, sent: batch.length, mode: "mock" };
  },
};

beforeAll(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  const tok = await db.query<{ name: string; token: string }>("SELECT name, token FROM tok");
  for (const { name, token } of tok.rows) if (token !== "") tokens.set(name, token);
  const people = await db.query<{ name: string; id: string; identifier: string | null }>(
    `SELECT n AS name, pg_temp.id(n)::text AS id,
            (SELECT lower(u.hr_edu_person_unique_id) FROM identity.user_account u WHERE u.id = pg_temp.id(n)) AS identifier
       FROM unnest(ARRAY['ana','dora','boris','marko','k1','k2','k3','z1','z2']) n`,
  );
  for (const row of people.rows) {
    ids.set(row.name, row.id);
    if (row.identifier !== null) identifiers.set(row.name, row.identifier);
  }
  const withActor: WithActor = (token, run) =>
    exclusive(db, async () => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token ?? ""]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(text: string, values?: readonly unknown[]) {
            const { rows } = await db.query<Row>(text, [...(values ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    });
  previews = createGradePreviews();
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createIsvuGradeRoutes({
      exports: createIsvuGradeExports(withActor),
      portFor: (slug) => {
        slugs.push(slug);
        return sourceOn ? port : null;
      },
      previews: {
        hold: (id, p) => previews.hold(id, p),
        take: (id, c) => previews.take(id, c),
        forget: (id) => previews.forget(id),
      },
      recordActivity: async () => undefined,
    }),
  });
});

afterEach(() => {
  sourceOn = true;
  refuseNext = false;
});

const post = async (who: string | null, path: string, body: unknown) => {
  const token = who === null ? undefined : tokens.get(who);
  const response = await fetch(`http://127.0.0.1:${running.port}${path}`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...(token === undefined ? {} : { cookie: `__Host-ductus_session=${token}` }),
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};
const previewPath = (course: string) =>
  `/api/v1/teacher/courses/${ids.get(course)}/isvu-grades/preview`;
const confirmPath = (course: string, exportId: string) =>
  `/api/v1/teacher/courses/${ids.get(course)}/isvu-grades/${exportId}/confirm`;
const typed = () => ({
  sourceCourseKey: "SYN-K1",
  grades: [
    { studentId: ids.get("dora")!, grade: 2 },
    { studentId: ids.get("boris")!, grade: 5 },
    { studentId: ids.get("ana")!, grade: 4 },
  ],
});
const KEY_A = "9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e01";
const KEY_B = "9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e02";
const exportRows = async () =>
  Number(
    (await db.query<{ n: string }>("SELECT count(*) AS n FROM institution.isvu_grade_export"))
      .rows[0]!.n,
  );

describe("teacher.isvu-grades-preview.post on PostgreSQL", () => {
  it("answers a teacher of the course each typed row, in their order, ready only for students the source lists", async () => {
    const got = await post("vesna", previewPath("k1"), typed());
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({
      mode: "mock",
      counts: { ready: 2, notEnrolled: 1 },
      rows: [
        { studentId: ids.get("dora"), grade: 2, rowStatus: "ready" },
        { studentId: ids.get("boris"), grade: 5, rowStatus: "not_enrolled" },
        { studentId: ids.get("ana"), grade: 4, rowStatus: "ready" },
      ],
    });
    expect(slugs.at(-1)).toBe("fak-a");
    // The database keeps the count, never a grade or a student.
    const kept = await db.query<Record<string, unknown>>(
      `SELECT row_count AS "rowCount", confirmed_at AS "confirmedAt", sent_count AS "sentCount",
            to_jsonb(e) AS "whole" FROM institution.isvu_grade_export e WHERE id = $1`,
      [got.body.exportId],
    );
    expect(kept.rows).toHaveLength(1);
    expect(kept.rows[0]).toMatchObject({ rowCount: 3, confirmedAt: null, sentCount: null });
    expect(JSON.stringify(kept.rows[0])).not.toMatch(/"grade"|ana|dora/u);
  });

  it.each([
    ["a teacher of another course", "marko", "k1", 403],
    ["an administrator", "iva", "k1", 403],
    ["a student of the course", "ana", "k1", 403],
    ["a teacher of another institution", "petra", "k1", 404],
    ["a teacher of K1 on another institution's course", "vesna", "k3", 404],
  ])("refuses %s", async (_name, who, course, status) => {
    const before = await exportRows();
    const got = await post(who, previewPath(course), typed());
    expect(got.status).toBe(status);
    expect(await exportRows()).toBe(before);
    expect(JSON.stringify(got.body)).not.toMatch(/grade/u);
  });

  it("refuses without a session and a grade outside 1 to 5 before the database", async () => {
    expect((await post(null, previewPath("k1"), typed())).status).toBe(401);
    const bad = { ...typed(), grades: [{ studentId: ids.get("ana"), grade: 6 }] };
    expect((await post("vesna", previewPath("k1"), bad)).body.code).toBe("invalid_input");
  });

  it("answers disabled when the institution's source is off, and 404 for a key the source does not know", async () => {
    sourceOn = false;
    const off = await post("vesna", previewPath("k1"), typed());
    expect(off.status).toBe(503);
    expect(off.body.code).toBe("disabled");
    sourceOn = true;
    const unknown = await post("vesna", previewPath("k1"), {
      ...typed(),
      sourceCourseKey: "SYN-NEMA",
    });
    expect(unknown.status).toBe(404);
  });

  it("refuses an assignment of another course and never exports a practice assignment", async () => {
    const other = await post("vesna", previewPath("k1"), {
      ...typed(),
      assignmentId: ids.get("z2"),
    });
    expect(other.status).toBe(404);
    const graded = await post("vesna", previewPath("k1"), {
      ...typed(),
      assignmentId: ids.get("z1"),
    });
    expect(graded.status).toBe(200);
    await db.exec(`
      INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by, is_practice)
      VALUES ('00000000-0000-4000-8000-0000000009f9', pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna'), true);
      INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at,
        due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
      VALUES ('00000000-0000-4000-8000-0000000009f9', 1, 'P9', 'Upute za izmišljenu vježbu.', 'essay', now(), now() + interval '30 days',
        'prohibited', '{}', 'basic', true, pg_temp.id('vesna'));`);
    const practice = "00000000-0000-4000-8000-0000000009f9";
    const before = await exportRows();
    const got = await post("vesna", previewPath("k1"), { ...typed(), assignmentId: practice });
    expect(got.status).toBe(409);
    expect(got.body.code).toBe("practice_assignment");
    expect(await exportRows()).toBe(before);
  });
});

describe("teacher.isvu-grades-confirm.post on PostgreSQL", () => {
  it("sends the ready rows once through the port, records who and how many, and replays by key", async () => {
    const preview = await post("vesna", previewPath("k1"), typed());
    const exportId = preview.body.exportId as string;
    sent.length = 0;
    const first = await post("vesna", confirmPath("k1", exportId), { requestKey: KEY_A });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ sent: 2, mode: "mock", replayed: false });
    expect(sent).toEqual([
      {
        key: "SYN-K1",
        rows: [
          { identifier: identifiers.get("dora"), grade: 2 },
          { identifier: identifiers.get("ana"), grade: 4 },
        ],
      },
    ]);
    const trail = await db.query<{ actor: string; sentCount: number }>(
      `SELECT actor_id::text AS actor, sent_count AS "sentCount" FROM audit.isvu_grade_export_event WHERE export_id = $1`,
      [exportId],
    );
    expect(trail.rows).toEqual([
      {
        actor: (await db.query<{ id: string }>("SELECT pg_temp.id('vesna')::text AS id")).rows[0]!
          .id,
        sentCount: 2,
      },
    ]);

    const again = await post("vesna", confirmPath("k1", exportId), { requestKey: KEY_A });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      sent: 2,
      replayed: true,
      confirmedAt: first.body.confirmedAt,
    });
    expect(sent).toHaveLength(1);
    const other = await post("vesna", confirmPath("k1", exportId), { requestKey: KEY_B });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe("already_confirmed");
    expect(sent).toHaveLength(1);
    expect(JSON.stringify([first.body, again.body, other.body])).not.toMatch(/grade/u);
  });

  it("refuses another teacher, an administrator and a student, and hides another course's preview", async () => {
    const preview = await post("vesna", previewPath("k1"), typed());
    const exportId = preview.body.exportId as string;
    expect((await post("marko", confirmPath("k1", exportId), { requestKey: KEY_A })).status).toBe(
      403,
    );
    expect((await post("iva", confirmPath("k1", exportId), { requestKey: KEY_A })).status).toBe(
      403,
    );
    expect((await post("ana", confirmPath("k1", exportId), { requestKey: KEY_A })).status).toBe(
      403,
    );
    expect((await post("marko", confirmPath("k2", exportId), { requestKey: KEY_A })).status).toBe(
      404,
    );
    expect((await post("petra", confirmPath("k1", exportId), { requestKey: KEY_A })).status).toBe(
      404,
    );
    expect(
      (
        await post("vesna", confirmPath("k1", "00000000-0000-4000-8000-0000000000ff"), {
          requestKey: KEY_A,
        })
      ).status,
    ).toBe(404);
    expect(sent.filter((s) => s.key === "never")).toHaveLength(0);
  });

  it("answers 410 for a preview the server no longer holds, and disabled when the source is off", async () => {
    // This test's withActor shares the test's one transaction and cannot roll
    // a step back (grades.test.ts covers the rollback), so the disabled
    // confirmation gets a preview of its own.
    const offPreview = await post("vesna", previewPath("k1"), typed());
    const before = sent.length;
    sourceOn = false;
    const off = await post("vesna", confirmPath("k1", offPreview.body.exportId as string), {
      requestKey: KEY_A,
    });
    expect(off.status).toBe(503);
    expect(off.body.code).toBe("disabled");
    expect(sent.length).toBe(before);
    sourceOn = true;
    const preview = await post("vesna", previewPath("k1"), typed());
    const exportId = preview.body.exportId as string;
    previews.forget(exportId);
    const gone = await post("vesna", confirmPath("k1", exportId), { requestKey: KEY_A });
    expect(gone.status).toBe(410);
    expect(gone.body.code).toBe("import_expired");
  });

  it("answers 503 and records nothing as sent when the source refuses the batch", async () => {
    const preview = await post("vesna", previewPath("k1"), typed());
    const exportId = preview.body.exportId as string;
    refuseNext = true;
    const before = sent.length;
    const refused = await post("vesna", confirmPath("k1", exportId), { requestKey: KEY_A });
    expect(refused.status).toBe(503);
    expect(sent.length).toBe(before);
  });
});
