// NF-N-OCJENA-SRV: the three working grade routes over HTTP against the migrated PostgreSQL. Only
// a teacher of a submitted graded work sets the grade; every other teacher, co-mentor,
// administrator and student is the same 403 on the write and the same 404 on the reads. The
// student reads nothing before the first publication and never an unpublished draft; a change
// needs a reason; a publication needs the published justification. Every answer says the grade is
// not official (ISVU). The grade is never computed from the rubric marks. OCJ-BODOVI-SRV: points
// next to the grade only as the teacher sends them, kept when the field is absent, bounded (422).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import { createStudentWorksReader, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createWorkRubricRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
// Tokens of db/main/tests/fixtures/institution.inc: one letter per person, by id.
const TEACHER = "A".repeat(43); // vesna, teacher of K1
const OTHER_TEACHER = "B".repeat(43); // marko, teacher of K2
const ADMIN = "C".repeat(43); // iva, administrator
const OWNER = "D".repeat(43); // ana, student of K1, owner of doc-a
const OTHER_STUDENT = "E".repeat(43); // dora, student of K1
const CO_MENTOR = "F".repeat(43); // boris, co-mentor of doc-a by work grant, student of K2
const OTHER_INSTITUTION = "I".repeat(43); // petra
type Entry = Record<string, unknown> & { readonly id: string };
type TeacherBody = {
  readonly official: false;
  readonly current: Entry | null;
  readonly shown: Entry | null;
  readonly history: readonly Entry[];
};

// What of the later draft (reason "Izmišljeni ponovni pregled.", points 12.5 of 20) or of the
// teacher-only fields could reach a student body. Walks the parsed body instead of matching the
// serialised text: a text pattern for 12.5 also matched a publishedAt such as "…T18:53:12.567Z"
// and failed at random (SRV train #1572, run 49012436258).
function draftTraces(body: unknown, path = "$"): string[] {
  if (typeof body === "string") {
    return /ponovni/iu.test(body) || body.trim() === "12.5" ? [`${path}: ${body}`] : [];
  }
  if (typeof body === "number") return body === 12.5 ? [`${path}: ${body}`] : [];
  if (Array.isArray(body))
    return body.flatMap((item, index) => draftTraces(item, `${path}[${index}]`));
  if (body === null || typeof body !== "object") return [];
  return Object.entries(body).flatMap(([key, value]) => [
    ...(/^(authorId|published|current|shown)$/u.test(key) ? [`${path}.${key}`] : []),
    ...draftTraces(value, `${path}.${key}`),
  ]);
}

it("finds draft traces by value, never in a timestamp or an id", () => {
  const clean = {
    official: false,
    grade: {
      id: "12512512-5125-4125-8125-125125125125",
      grade: "3",
      reason: "Izmišljeni razlog.",
      publishedAt: "2026-12-12T18:53:12.567Z",
      points: { value: 12, max: 20 },
    },
    history: [],
  };
  expect(draftTraces(clean)).toEqual([]);
  // The old text pattern found 12.5 in the timestamp of this same clean body.
  expect(JSON.stringify(clean)).toMatch(/12\.5/u);
  expect(draftTraces({ grade: { reason: "Izmišljeni ponovni pregled." } })).toEqual([
    "$.grade.reason: Izmišljeni ponovni pregled.",
  ]);
  expect(draftTraces({ history: [{ points: { value: 12.5, max: 20 } }] })).toEqual([
    "$.history[0].points.value: 12.5",
  ]);
  expect(draftTraces({ grade: { authorId: null, published: false } })).toEqual([
    "$.grade.authorId",
    "$.grade.published",
  ]);
});

it("keeps a working grade with its history and shows the student only what was published", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let running: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    await db.exec(
      readFileSync(new URL("institution.inc", FIXTURES), "utf8").replace(
        /^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu,
        "",
      ),
    );
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    const vesna = (await db.query<{ id: string }>("SELECT pg_temp.id('vesna') AS id")).rows[0]!.id;

    let gradeQueries = 0;
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<Row>(text: string, values?: readonly unknown[]) {
              if (text.includes("collaboration.put_work_grade")) gradeQueries++;
              const { rows } = await db.query<Row>(text, [...(values ?? [])]);
              return { rows, rowCount: rows.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
          await db.query("SELECT set_config('app.session_token', '', true)");
        }
      });

    running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createWorkRubricRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${running.port}/api/v1`;
    const send = (method: string, path: string, token: string, payload: unknown) =>
      fetch(`${base}${path}`, {
        method,
        headers: {
          cookie: `__Host-ductus_session=${token}`,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      });
    const put = (token: string, payload: unknown, documentId = "doc-a") =>
      send("PUT", `/teacher/works/${documentId}/grade`, token, payload);
    const get = (path: string, token: string) =>
      fetch(`${base}${path}`, { headers: { cookie: `__Host-ductus_session=${token}` } });
    const history = (token: string, documentId = "doc-a") =>
      get(`/teacher/works/${documentId}/grade`, token);
    const read = (token: string, documentId = "doc-a") => get(`/works/${documentId}/grade`, token);

    // "Moji radovi" names the grade exactly as the work's own read does, a draft never.
    const works = createStudentWorksReader(withActor);
    const listed = async () => {
      const list = await works.works(OWNER);
      expect(list.map(({ workId }) => workId)).toEqual(["doc-a"]);
      expect(list[0]).toHaveProperty("publishedGrade");
      const own = ((await (await read(OWNER)).json()) as { grade: Entry | null }).grade;
      expect(list[0]!.publishedGrade).toEqual(
        own === null
          ? null
          : {
              official: false,
              grade: own.grade,
              points: own.points,
              publishedAt: own.publishedAt,
            },
      );
      expect(draftTraces(list)).toEqual([]);
      return list[0]!.publishedGrade?.grade ?? null;
    };
    expect(await listed()).toBeNull();

    // A rubric mark on the work: it never becomes a grade.
    expect(
      (await send("PUT", "/teacher/works/doc-a/rubric/topic", TEACHER, { level: 2, note: null }))
        .status,
    ).toBe(200);

    // Before submission and before any grade.
    expect(await (await history(TEACHER)).json()).toEqual({
      official: false,
      current: null,
      shown: null,
      history: [],
    });
    expect(await (await read(OWNER)).json()).toEqual({ official: false, grade: null, history: [] });
    expect((await put(TEACHER, { grade: "4", reason: null, publish: false })).status).toBe(409);

    await db.exec(`
      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
      INSERT INTO evidence.submission_request (
        id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
        revision, content_hash, requested_at
      )
      VALUES ('00000000-0000-4000-8000-000000337e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
              'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
      SET CONSTRAINTS ALL IMMEDIATE;
      RESET ROLE;
      INSERT INTO pg_temp.ref VALUES ('z1-due', (SELECT due_at::text FROM institution.assignment_version
        WHERE assignment_id = pg_temp.id('z1') AND version_no = 2));
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.submission (
        submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
        artifact_hash, requested_at, due_at, recorded_at
      )
      SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
             q.content_hash, q.requested_at, (SELECT val::timestamptz FROM pg_temp.ref WHERE name = 'z1-due'),
             q.requested_at + interval '2 seconds'
        FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000337e01';
      RESET ROLE;
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
      VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
      SET LOCAL ROLE ductus_identity;
      INSERT INTO institution.work_grant (institution_id, assignment_id, student_id, grantee_id, kind, actions,
                                          valid_from, valid_to, granted_by)
      VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('boris'), 'co_mentor',
              '{read_text,comment}', now() - interval '1 day', now() + interval '1 day', pg_temp.id('vesna'));
      RESET ROLE;
    `);
    const submissions = async () =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM evidence.submission")).rows[0]
        ?.n;
    const submissionsBefore = await submissions();

    // Refusals: one 403 on the write and one 404 on the reads, the administrator included.
    for (const token of [
      OTHER_TEACHER,
      ADMIN,
      OWNER,
      OTHER_STUDENT,
      CO_MENTOR,
      OTHER_INSTITUTION,
    ]) {
      const refused = await put(token, { grade: "4", reason: null, publish: false });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "forbidden" });
      expect((await history(token)).status).toBe(404);
    }
    for (const token of [OTHER_TEACHER, ADMIN, OTHER_STUDENT, CO_MENTOR, OTHER_INSTITUTION]) {
      expect((await read(token)).status).toBe(404);
    }
    expect(
      (await put(TEACHER, { grade: "4", reason: null, publish: false }, "doc-missing")).status,
    ).toBe(403);
    expect(
      (await put(TEACHER, { grade: "4", reason: null, publish: false }, " doc-a")).status,
    ).toBe(404);
    expect((await history(TEACHER, "doc-missing")).status).toBe(404);
    expect((await read(OWNER, "doc-missing")).status).toBe(404);
    expect((await put("X".repeat(43), { grade: "4", reason: null, publish: false })).status).toBe(
      401,
    );
    expect((await read("X".repeat(43))).status).toBe(401);
    for (const bad of [
      { grade: 4, reason: null, publish: false },
      { grade: "6", reason: null, publish: false },
      { grade: "4.5", reason: null, publish: false },
      { grade: "pass", reason: null, publish: false },
      { grade: "4", reason: null, publish: false, points: 87 },
      { grade: "4", reason: null },
      { grade: "4", reason: "   ", publish: false },
    ]) {
      expect((await put(TEACHER, bad)).status).toBe(422);
    }
    const beforeInvalid = gradeQueries;
    expect((await put(TEACHER, { grade: "4", reason: "\u0000", publish: false })).status).toBe(422);
    expect(gradeQueries).toBe(beforeInvalid);
    expect((await (await history(TEACHER)).json()) as TeacherBody).toMatchObject({ history: [] });

    // A first draft grade; the student sees nothing.
    const first = await put(TEACHER, { grade: "4", reason: null, publish: false });
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const firstBody = (await first.json()) as TeacherBody;
    const draft = {
      id: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      grade: "4",
      previousGrade: null,
      reason: null,
      published: false,
      justificationId: null,
      authorId: vesna,
      recordedAt: expect.any(String),
      points: null,
      previousPoints: null,
      rubricVersion: 0,
      justificationRubricVersion: null,
    };
    expect(firstBody).toEqual({ official: false, current: draft, shown: null, history: [draft] });
    expect(await (await put(TEACHER, { grade: "4", reason: null, publish: false })).json()).toEqual(
      firstBody,
    );
    expect(await (await read(OWNER)).json()).toEqual({ official: false, grade: null, history: [] });

    expect(await listed()).toBeNull();

    // A change needs a reason; a publication needs the published justification.
    expect((await put(TEACHER, { grade: "3", reason: null, publish: false })).status).toBe(422);
    const noJustification = await put(TEACHER, {
      grade: "3",
      reason: "Izmišljeni razlog.",
      publish: true,
    });
    expect(noJustification.status).toBe(409);
    const justification = await send(
      "POST",
      "/teacher/works/doc-a/assessment-publication",
      TEACHER,
      {
        rubricVersion: 0,
        selectedLevels: [],
        feedback: "Izmišljeno obrazloženje.",
      },
    );
    expect(justification.status).toBe(200);
    const { id: justificationId } = (await justification.json()) as { id: string };

    // OC-253: Marko is a K1 assistant without a seminar group covering Ana's work.
    await withActor(TEACHER, async (tx) => {
      await tx.query("SELECT institution.set_course_holder(pg_temp.id('k1'), pg_temp.id('vesna'))");
      await tx.query(
        "SELECT institution.replace_course_assistants(pg_temp.id('k1'), ARRAY[pg_temp.id('marko')])",
      );
    });
    const assistant = OTHER_TEACHER;
    const team = await withActor(assistant, (tx) =>
      tx.query("SELECT institution.read_teaching_team_view(pg_temp.id('k1')) AS team"),
    );
    expect(team.rows[0]).toMatchObject({ team: { role: "assistant", groups: [] } });

    const publication = { grade: "3", reason: "Izmišljeni razlog.", publish: true };
    const denied = await put(assistant, publication);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "forbidden" });
    expect(await (await history(TEACHER)).json()).toEqual(firstBody);
    expect(await (await read(OWNER)).json()).toEqual({ official: false, grade: null, history: [] });

    const acceptedPublication = await put(TEACHER, publication);
    expect(acceptedPublication.status).toBe(200);
    const published = (await acceptedPublication.json()) as TeacherBody;
    expect(published.shown).toMatchObject({
      grade: "3",
      previousGrade: "4",
      reason: "Izmišljeni razlog.",
      published: true,
      justificationId,
    });
    expect(published.history).toHaveLength(2);

    // A later draft stays with the teacher.
    const later = (await (
      await put(TEACHER, { grade: "5", reason: "Izmišljeni ponovni pregled.", publish: false })
    ).json()) as TeacherBody;
    expect(later.current).toMatchObject({ grade: "5", previousGrade: "3", published: false });
    expect(later.shown?.id).toBe(published.shown?.id);

    // OCJ-BODOVI-SRV: points. Refused callers stay refused; bad points never reach the database.
    expect(
      (await put(ADMIN, { grade: "5", reason: null, publish: false, points: { value: 1, max: 2 } }))
        .status,
    ).toBe(403);
    const beforeBadPoints = gradeQueries;
    for (const points of [
      { value: 12.55, max: 20 },
      { value: 21, max: 20 },
      { value: 1, max: 0 },
      { value: 1, max: 1000.5 },
      { value: -1, max: 20 },
    ]) {
      expect(
        (await put(TEACHER, { grade: "5", reason: null, publish: false, points })).status,
      ).toBe(422);
    }
    expect(gradeQueries).toBe(beforeBadPoints);
    for (const points of [{ value: "1", max: 20 }, { value: 1 }, { value: 1, max: 2, sum: 3 }, 5]) {
      expect(
        (await put(TEACHER, { grade: "5", reason: null, publish: false, points })).status,
      ).toBe(422);
    }
    const withPoints = (await (
      await put(TEACHER, {
        grade: "5",
        reason: null,
        publish: false,
        points: { value: 12.5, max: 20 },
      })
    ).json()) as TeacherBody;
    expect(withPoints.current).toMatchObject({
      grade: "5",
      previousGrade: "5",
      reason: null,
      published: false,
      points: { value: 12.5, max: 20 },
      previousPoints: null,
    });
    // Without the field the points stay: the same grade is a retry.
    expect(
      (await (
        await put(TEACHER, { grade: "5", reason: null, publish: false })
      ).json()) as TeacherBody,
    ).toEqual(withPoints);
    // A change of points needs a reason.
    expect(
      (
        await put(TEACHER, {
          grade: "5",
          reason: null,
          publish: false,
          points: { value: 13, max: 20 },
        })
      ).status,
    ).toBe(422);

    const ownerRead = await read(OWNER);
    expect(ownerRead.status).toBe(200);
    expect(ownerRead.headers.get("cache-control")).toBe("no-store");
    const shown = {
      id: published.shown?.id,
      grade: "3",
      previousGrade: null,
      reason: "Izmišljeni razlog.",
      justificationId,
      publishedAt: published.shown?.recordedAt,
      points: null,
      previousPoints: null,
      rubricVersion: 0,
      justificationRubricVersion: 0,
    };
    expect(await ownerRead.json()).toEqual({ official: false, grade: shown, history: [shown] });
    expect(draftTraces(await (await read(OWNER)).json())).toEqual([]);
    expect(await listed()).toBe("3");
    expect(await works.works(OTHER_STUDENT)).toEqual([]);

    // The grade was never computed from the rubric mark, and no submission changed.
    expect(
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM collaboration.work_grade"))
        .rows[0]?.n,
    ).toBe(4);
    expect(await submissions()).toBe(submissionsBefore);

    // ARH-C1: a grade bound to the submission the teacher saw.
    const seen = (
      await db.query<{ id: string }>(
        "SELECT id FROM evidence.submission WHERE submission_request_id = '00000000-0000-4000-8000-000000337e01'",
      )
    ).rows[0]!.id;
    const older = "00000000-0000-4000-8000-000000337e99";
    const entries = async () => ((await (await history(TEACHER)).json()) as TeacherBody).history;
    const bound = { grade: "4", reason: "Izmišljena ispravka.", publish: false };
    const outdated = await put(TEACHER, { ...bound, expectedSubmissionId: older });
    expect(outdated.status).toBe(409);
    expect(await outdated.json()).toMatchObject({ code: "conflict" });
    expect(await entries()).toHaveLength(4);
    // Without a relation the answer is the same 403 for the right and for the wrong submission.
    for (const token of [OTHER_TEACHER, ADMIN, OWNER, CO_MENTOR, OTHER_INSTITUTION]) {
      const answers = [];
      for (const expectedSubmissionId of [seen, older]) {
        const refused = await put(token, { ...bound, expectedSubmissionId });
        const { code, messageKey } = (await refused.json()) as Record<string, unknown>;
        answers.push({ status: refused.status, code, messageKey });
      }
      expect(answers[0]).toMatchObject({ status: 403, code: "forbidden" });
      expect(answers[1]).toEqual(answers[0]);
    }

    const accepted = await put(TEACHER, { ...bound, expectedSubmissionId: seen });
    expect(accepted.status).toBe(200);
    expect(((await accepted.json()) as TeacherBody).current).toMatchObject({
      grade: "4",
      previousGrade: "5",
    });
    expect((await entries()).map((entry) => entry.grade)).toEqual(["4", "3", "5", "5", "4"]);

    const requestKey = "6f1f7c1e-0000-4000-8000-000000337e01";
    const keyed = { grade: "2", reason: "Izmišljena ispravka.", publish: false, requestKey };
    // A key does not replace the check of the submission: shown none, or another one, is refused.
    for (const shown of [{ expectedNoSubmission: true }, { expectedSubmissionId: older }]) {
      const refused = await put(TEACHER, { ...keyed, ...shown });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ code: "conflict" });
    }
    expect(await entries()).toHaveLength(5);

    // The refused key is still free. The same request again answers the same and adds nothing.
    const keptOnce = await put(TEACHER, keyed);
    expect(keptOnce.status).toBe(200);
    const keptBody = await keptOnce.json();
    const again = await put(TEACHER, { ...keyed, requestKey: requestKey.toUpperCase() });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(keptBody);
    expect(await entries()).toHaveLength(6);
    // Also after a newer grade, which stays the current one.
    expect((await put(TEACHER, { ...bound, grade: "3" })).status).toBe(200);
    const late = await put(TEACHER, keyed);
    expect(late.status).toBe(200);
    expect(((await late.json()) as TeacherBody).current).toMatchObject({ grade: "3" });
    expect(await entries()).toHaveLength(7);
    // A used key does not hide that the teacher now says there was no submission.
    expect((await put(TEACHER, { ...keyed, expectedNoSubmission: true })).status).toBe(409);
    const reused = await put(TEACHER, { ...keyed, grade: "1" });
    expect(reused.status).toBe(409);
    expect(await reused.json()).toMatchObject({ code: "conflict" });
    // Without a relation a used key and a new one get the same 403.
    for (const token of [OTHER_TEACHER, ADMIN, OWNER, CO_MENTOR, OTHER_INSTITUTION]) {
      const answers = [];
      for (const key of [requestKey, "6f1f7c1e-0000-4000-8000-000000337e02"]) {
        const refused = await put(token, { ...keyed, requestKey: key });
        const { code, messageKey } = (await refused.json()) as Record<string, unknown>;
        answers.push({ status: refused.status, code, messageKey });
      }
      expect(answers[0]).toMatchObject({ status: 403, code: "forbidden" });
      expect(answers[1]).toEqual(answers[0]);
    }
    expect(await entries()).toHaveLength(7);

    // The same key rules for a rubric mark: a repeat writes nothing and answers with what is stored.
    const markKey = "6f1f7c1e-0000-4000-8000-000000337e03";
    const newerKey = "6f1f7c1e-0000-4000-8000-000000337e04";
    const putMark = (token: string, body: object) =>
      send("PUT", "/teacher/works/doc-a/rubric/topic/submission", token, {
        level: 2,
        note: "Izmišljena bilješka.",
        expectedSubmissionId: seen,
        requestKey: markKey,
        ...body,
      });
    const markedOnce = await putMark(TEACHER, {});
    expect(markedOnce.status).toBe(200);
    const markBody = await markedOnce.json();
    expect(markBody).toEqual({ criterionId: "topic", level: 2, note: "Izmišljena bilješka." });
    const markedAgain = await putMark(TEACHER, { requestKey: markKey.toUpperCase() });
    expect(markedAgain.status).toBe(200);
    expect(await markedAgain.json()).toEqual(markBody);
    // After a newer mark the repeat of the older one leaves it and answers with it.
    expect((await putMark(TEACHER, { level: 1, note: null, requestKey: newerKey })).status).toBe(
      200,
    );
    const lateMark = await putMark(TEACHER, {});
    expect(lateMark.status).toBe(200);
    expect(await lateMark.json()).toEqual({ criterionId: "topic", level: 1, note: null });
    const reusedMark = await putMark(TEACHER, { level: 0 });
    expect(reusedMark.status).toBe(409);
    expect(await reusedMark.json()).toMatchObject({ code: "conflict" });
    for (const token of [OTHER_TEACHER, ADMIN, OWNER, CO_MENTOR, OTHER_INSTITUTION]) {
      for (const key of [markKey, "6f1f7c1e-0000-4000-8000-000000337e05"]) {
        const refused = await putMark(token, { requestKey: key });
        expect(refused.status).toBe(404);
        expect(await refused.json()).toMatchObject({ code: "not_found" });
      }
    }

    // OC-7: a new rubric version. The entries keep theirs, and a named version must be in force.
    const levels = ["Slabo", "Dobro", "Izvrsno"].map((label) => ({ label, descriptor: "" }));
    await withActor(TEACHER, (tx) =>
      tx.query("SELECT 1 FROM app.publish_assignment_rubric(pg_temp.id('z1'), 0, $1::jsonb)", [
        JSON.stringify([{ id: "tema", title: "Izmišljena tema", levels }]),
      ]),
    );
    const versions = async () => (await entries()).map((entry) => entry.rubricVersion);
    expect(await versions()).toEqual([0, 0, 0, 0, 0, 0, 0]);
    const confirm = { grade: "3", reason: null, publish: false };
    const invalid = gradeQueries;
    for (const rubricVersion of [-1, 1.5, "1", null, 2 ** 31]) {
      const refused = await put(TEACHER, { ...confirm, rubricVersion });
      expect(refused.status).toBe(422);
      expect(JSON.stringify(await refused.json())).not.toMatch(/rubricVersion|1\.5|2147483648/u);
    }
    expect(gradeQueries).toBe(invalid);
    for (const rubricVersion of [0, 2]) {
      const refused = await put(TEACHER, { ...confirm, rubricVersion });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ code: "conflict" });
    }
    for (const token of [OTHER_TEACHER, ADMIN, OWNER, CO_MENTOR, OTHER_INSTITUTION]) {
      const answers = [];
      for (const rubricVersion of [1, 2]) {
        const refused = await put(token, { ...confirm, rubricVersion });
        const { code, messageKey } = (await refused.json()) as Record<string, unknown>;
        answers.push({ status: refused.status, code, messageKey });
      }
      expect(answers[0]).toMatchObject({ status: 403, code: "forbidden" });
      expect(answers[1]).toEqual(answers[0]);
    }
    expect((await put(TEACHER, confirm)).status).toBe(200);
    expect(await versions()).toHaveLength(7);
    // The same grade under the version in force is a new entry; the student still sees the old one.
    const confirmed = await put(TEACHER, { ...confirm, rubricVersion: 1 });
    expect(((await confirmed.json()) as TeacherBody).current).toMatchObject({
      grade: "3",
      rubricVersion: 1,
      published: false,
    });
    expect(await versions()).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(await (await read(OWNER)).json()).toEqual({
      official: false,
      grade: shown,
      history: [shown],
    });
    expect((await put(TEACHER, { ...confirm, publish: true, rubricVersion: 1 })).status).toBe(200);
    expect(((await (await read(OWNER)).json()) as { grade: Entry }).grade).toMatchObject({
      grade: "3",
      rubricVersion: 1,
      justificationRubricVersion: 0,
    });

    // OC-85: a teacher with a second factor confirms it again before a published grade changes.
    const current = async () =>
      ((await (await read(OWNER)).json()) as { grade: Entry }).grade.grade as string;
    await db.exec(`INSERT INTO identity.totp_credential
        (id, user_id, institution_id, secret_ciphertext, secret_nonce, confirmed_at, last_step)
      VALUES ('00000000-0000-4000-8000-000000337f01', pg_temp.id('vesna'), pg_temp.id('fak_a'),
              decode(repeat('aa', 36), 'hex'), decode(repeat('bb', 12), 'hex'), now(), 1)`);
    const confirmedAgo = (minutes: number) =>
      db.query(
        `INSERT INTO identity.session_webauthn_confirmation AS f
           (session_id, institution_id, credential_id, factor_kind, confirmed_at, expires_at)
         SELECT s.id, s.institution_id, '00000000-0000-4000-8000-000000337f01', 'totp',
                clock_timestamp() - make_interval(mins => $1), s.expires_at
           FROM identity.session s WHERE s.token_hash = sha256(convert_to($2, 'UTF8'))
         ON CONFLICT (session_id, factor_kind) DO UPDATE SET confirmed_at = excluded.confirmed_at`,
        [minutes, TEACHER],
      );
    const change = { grade: "5", reason: "Izmišljeni ispravak ocjene.", publish: true };
    const kept = (await entries()).length;
    for (const confirm of [async () => undefined, () => confirmedAgo(16)]) {
      await confirm();
      const refused = await put(TEACHER, change);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({
        code: "forbidden",
        reason: "second_factor_required",
        reasonKey: "adminSettings.secondFactorRequired",
      });
    }
    // Without a relation the answer does not say that a published grade is there.
    expect(await (await put(OTHER_TEACHER, change)).json()).not.toHaveProperty("reason");
    expect(await entries()).toHaveLength(kept);
    expect(await current()).toBe("3");
    expect((await put(TEACHER, { ...change, publish: false })).status).toBe(200);
    await confirmedAgo(1);
    expect((await put(TEACHER, change)).status).toBe(200);
    expect(await current()).toBe("5");
  } finally {
    await running?.close();
    await settled(db);
    await db.close();
  }
});
