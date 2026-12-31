import { afterEach, expect, it, vi } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  startServer,
  type Running,
  type TeachingRecord,
} from "../index.ts";

import { createTeacherWorkingCriteriaRoutesFor } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "E".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const IDS = ["topic", "structure", "sources", "method", "language", "formatting"];

let running: Running | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Query = (sql: string, values?: readonly unknown[]) => Promise<object[]>;

async function fixture(query: Query) {
  const spy = vi.fn(query);
  const recordTeaching = vi.fn<TeachingRecord>();
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const rows = await spy(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createTeacherWorkingCriteriaRoutesFor(
      { withActor: withRefs(withActor) },
      recordTeaching,
    ),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/teacher/works/${DOCUMENT}/working-criteria`;
  return { list: base, one: (id: string) => `${base}/${id}`, spy, recordTeaching };
}

const STUDENT_URL = `/api/v1/student/works/${DOCUMENT}/working-criteria`;
const VESNA = "00000000-0000-4000-8000-0000000000a1";
const MARKO = "00000000-0000-4000-8000-0000000000a2";
const teacherRows = (
  teacherId: string,
  name: [string, string] | null,
  set: Record<string, [number | null, string | null]> = {},
) =>
  // The database answers snake_case keys; built from pairs (naming-convention).
  rows(set).map((row) => ({
    ...Object.fromEntries([
      ["teacher_id", teacherId],
      ["given_name", name?.[0] ?? null],
      ["family_name", name?.[1] ?? null],
    ]),
    ...row,
  }));

const put = (url: string, body: unknown, headers: Record<string, string> = HEADERS) =>
  fetch(url, { method: "PUT", headers, body: JSON.stringify(body) });
const refusal = (code: string) => Object.assign(new Error("refused"), { code });
const rows = (set: Record<string, [number | null, string | null]> = {}) =>
  IDS.map((id) => ({ id, assessment: set[id]?.[0] ?? null, note: set[id]?.[1] ?? null }));

it("reads the six criteria in order and saves, replaces and clears one", async () => {
  const state: Record<string, [number | null, string | null]> = {};
  const { list, one, spy, recordTeaching } = await fixture(async (sql, values) => {
    if (sql.includes("list_working_criteria(")) return rows(state);
    state[String(values?.[1])] = [values?.[2] as number | null, values?.[3] as string | null];
    return [{ id: values?.[1], assessment: values?.[2], note: values?.[3] }];
  });
  const first = await fetch(list, { headers: { cookie: COOKIE } });
  expect(first.status).toBe(200);
  expect(recordTeaching).not.toHaveBeenCalled(); // a read records nothing
  const body = (await first.json()) as { criteria: { id: string; label: string }[] };
  expect(body.criteria.map((c) => c.id)).toEqual(IDS);
  expect(body.criteria[0]!.label).toBe("workingCriteria.topic");
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("list_working_criteria("), [DOCUMENT]);

  const saved = await put(one("sources"), { assessment: 1, note: "Izmišljena napomena." });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({
    id: "sources",
    label: "workingCriteria.sources",
    assessment: 1,
    note: "Izmišljena napomena.",
  });
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("save_working_criterion("), [
    DOCUMENT,
    "sources",
    1,
    "Izmišljena napomena.",
  ]);
  const zero = await put(one("language"), { assessment: 0, note: null });
  expect((await zero.json()) as object).toMatchObject({ assessment: 0, note: null });
  const reread = (await (await fetch(list, { headers: { cookie: COOKIE } })).json()) as {
    criteria: { id: string; assessment: number | null; note: string | null }[];
  };
  expect(reread.criteria.find((c) => c.id === "sources")).toMatchObject({ assessment: 1 });
  expect(reread.criteria.find((c) => c.id === "language")?.assessment).toBe(0);

  const cleared = await put(one("sources"), { assessment: null, note: null });
  expect(await cleared.json()).toMatchObject({ id: "sources", assessment: null, note: null });
  // KONZ-NASTAVA-SRV: each accepted save is one change of the criteria of the work.
  expect(recordTeaching.mock.calls.map((call) => call.slice(2))).toEqual([
    ["criteria_changed", "work", DOCUMENT],
    ["criteria_changed", "work", DOCUMENT],
    ["criteria_changed", "work", DOCUMENT],
  ]);
  expect(recordTeaching.mock.calls.every((call) => call[0] === TOKEN)).toBe(true);
});

it("answers the same 404 for the student, another teacher, an unknown criterion", async () => {
  const { list, one, spy, recordTeaching } = await fixture(async () => {
    throw refusal("ZD403");
  });
  expect((await fetch(list, { headers: { cookie: COOKIE } })).status).toBe(404);
  expect((await put(one("sources"), { assessment: 1, note: null })).status).toBe(404);
  const before = spy.mock.calls.length;
  expect((await put(one("ocjena"), { assessment: 1, note: null })).status).toBe(404);
  expect(spy.mock.calls.length).toBe(before);
  expect(recordTeaching).not.toHaveBeenCalled();
});

it("refuses before the database: no session, wrong body, assessment 3, blank note", async () => {
  const { list, one, spy, recordTeaching } = await fixture(async () => rows());
  expect((await fetch(list)).status).toBe(401);
  expect(
    (
      await put(
        one("sources"),
        { assessment: 1, note: null },
        { origin: ORIGIN, "content-type": "application/json" },
      )
    ).status,
  ).toBe(401);
  expect((await put(one("sources"), { assessment: 3, note: null })).status).toBe(422);
  expect((await put(one("sources"), { assessment: 1 })).status).toBe(422);
  expect((await put(one("sources"), { assessment: 1, note: null, points: 5 })).status).toBe(422);
  expect((await put(one("sources"), { assessment: 1, note: "   " })).status).toBe(422);
  expect((await put(one("sources"), { assessment: 1, note: "a‮b" })).status).toBe(422);
  expect(spy).not.toHaveBeenCalled();
  expect(recordTeaching).not.toHaveBeenCalled();
});

it("maps database refusals and a malformed answer", async () => {
  let mode = "ZD422";
  const { list, one, recordTeaching } = await fixture(async (sql) => {
    if (mode === "bad" && sql.includes("list_")) return rows().slice(0, 5);
    if (mode === "ZD401") throw refusal("ZD401");
    throw refusal(mode);
  });
  expect((await put(one("sources"), { assessment: 1, note: null })).status).toBe(422);
  mode = "ZD401";
  expect((await fetch(list, { headers: { cookie: COOKIE } })).status).toBe(401);
  mode = "bad";
  expect((await fetch(list, { headers: { cookie: COOKIE } })).status).toBe(503);
  mode = "XX000";
  expect((await put(one("sources"), { assessment: 1, note: null })).status).toBe(503);
  // 422, 401 and 503 answers are no action of teaching.
  expect(recordTeaching).not.toHaveBeenCalled();
});

it("gives the owner student each teacher's criteria separately", async () => {
  const { spy } = await fixture(async () => [
    ...teacherRows(VESNA, ["Izmišljena", "Nastavnica"], { sources: [1, "Izmišljena napomena."] }),
    ...teacherRows(MARKO, null, { sources: [2, null], language: [0, null] }),
  ]);
  const answer = await fetch(`http://127.0.0.1:${running!.port}${STUDENT_URL}`, {
    headers: { cookie: COOKIE },
  });
  expect(answer.status).toBe(200);
  const body = (await answer.json()) as {
    teachers: {
      teacherId: string;
      teacherName: { givenName: string; familyName: string } | null;
      criteria: { id: string; assessment: number | null; note: string | null }[];
    }[];
  };
  expect(body.teachers.map((t) => t.teacherId)).toEqual([VESNA, MARKO]);
  expect(body.teachers[0]!.teacherName).toEqual({
    givenName: "Izmišljena",
    familyName: "Nastavnica",
  });
  expect(body.teachers[1]!.teacherName).toBeNull();
  expect(body.teachers.map((t) => t.criteria.map((c) => c.id))).toEqual([IDS, IDS]);
  expect(body.teachers[0]!.criteria[2]).toMatchObject({
    assessment: 1,
    note: "Izmišljena napomena.",
  });
  expect(body.teachers[1]!.criteria[2]).toMatchObject({ assessment: 2, note: null });
  expect(body.teachers[1]!.criteria[4]).toMatchObject({ assessment: 0 });
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("student_working_criteria("), [
    DOCUMENT,
  ]);
});

it("answers the student read: none yet, 401, the same 404, 503 for a malformed answer", async () => {
  let mode = "empty";
  const { spy } = await fixture(async () => {
    if (mode === "empty") return [];
    if (mode === "split")
      return [...teacherRows(VESNA, null).slice(0, 3), ...teacherRows(MARKO, null)];
    if (mode === "twice") return [...teacherRows(VESNA, null), ...teacherRows(VESNA, null)];
    if (mode === "uuid") return teacherRows("Nije-UUID", null);
    if (mode === "half-name") return teacherRows(VESNA, ["Izmišljena", null as unknown as string]);
    throw refusal(mode);
  });
  const url = `http://127.0.0.1:${running!.port}${STUDENT_URL}`;
  const read = () => fetch(url, { headers: { cookie: COOKIE } });
  const empty = await read();
  expect(empty.status).toBe(200);
  expect(await empty.json()).toEqual({ teachers: [] });
  expect((await fetch(url)).status).toBe(401);
  const calls = spy.mock.calls.length;
  mode = "ZD403";
  expect((await read()).status).toBe(404);
  mode = "ZD401";
  expect((await read()).status).toBe(401);
  for (const bad of ["split", "twice", "uuid", "half-name", "XX000"]) {
    mode = bad;
    expect((await read()).status).toBe(503);
  }
  expect(spy.mock.calls.length).toBe(calls + 7);
});

// SRV-V17-RUBRIC-DEF: the rubric of an assignment is a separate, student-visible thing (the words of
// the criteria and levels the teacher chose, before submitting). It must hold no assessment,
// working note or mark of any work.
const RUBRIC_ROUTE = "student.assignment-rubric.get";
// SRV-ED35 (Daniel 26. 11. 2026, replacing B-9): the owner student's read of the
// working criteria remains a separately scoped read.
const STUDENT_ROUTE = "student.working-criteria.get";
const EXERCISE_PUBLICATION_ROUTE = "student.exercise-rubric-publication.get";
// NF-N-OBRAZ-SRV: the published levels and justification of a graded work, read the same way.
const ASSESSMENT_PUBLICATION_ROUTE = "student.assessment-publication.get";
// NF-N-PRIGOVOR-SRV: the student's objection to that publication names one of its published
// criteria (criterionId) and the notification names the kind assessment_objection; neither carries
// a level, a mark, a working note or the teacher's private text.
const OBJECTION_ROUTES = [
  "student.assessment-objections.get",
  "student.assessment-objection.post",
  "notifications.assessment-objections.list.get",
];

it("keeps criteria out of every other student-facing and export contract", () => {
  const found = ROUTES.filter(
    (route) => route.access !== "course_teacher" && route.access !== "teacher",
  )
    .filter((route) => route.id !== RUBRIC_ROUTE && route.id !== STUDENT_ROUTE)
    .filter((route) =>
      /criteri|assessment|working/iu.test(
        // KONZ-CITANJE-SRV: the action log names the event `criteria_changed`
        // (a code of its closed list of actions, KONZ-NASTAVA-SRV), never a
        // criterion; only that exact code is left out of the search.
        // FAK-10-SRV: a faculty's rule about AI may apply to exams ("assessment" of its closed list),
        // which is no assessment of anybody.
        JSON.stringify([route.responses, route.request])
          .replaceAll('"criteria_changed"', "")
          .replaceAll('{"type":"string","const":"assessment"}', "")
          .replaceAll('{"const":"assessment","type":"string"}', ""),
      ),
    )
    .map((route) => route.id);
  // OC-54: a question for the discussion names one criterion of the rubric (version, id, title)
  // the teacher linked it to, never a working criterion or a mark.
  const COMMENTS = "collaboration.comments.post";
  const interview = [
    "work.interview.get",
    "work.interview-questions.post",
    "work.interview-question-close.post",
    "work.interview-question-criterion.put",
    "work.interview-invite.post",
    "work.interview-appointment.put",
    "work.interview-held.post",
  ];
  expect(found).toEqual([
    EXERCISE_PUBLICATION_ROUTE,
    ASSESSMENT_PUBLICATION_ROUTE,
    COMMENTS,
    ...interview,
    ...OBJECTION_ROUTES,
  ]);
  // OC-22: a comment names the criterion a teacher linked its thread to (version, id, title), and
  // no level, mark, points or grade; what the student gets of it is held by db/main/tests/574.
  const comments = ROUTES.find((route) => route.id === COMMENTS);
  expect(comments?.access).toBe("owner_or_course_teacher");
  expect(JSON.stringify(comments?.responses)).not.toMatch(
    /"(?:selectedLevels|level|feedback|marks|note|private[^"]*|grade|score|points|rank|weight|total)":/iu,
  );
  for (const id of interview) {
    const route = ROUTES.find((candidate) => candidate.id === id);
    expect(route?.access).toBe("owner_or_course_teacher");
    expect(JSON.stringify(route?.responses)).not.toMatch(
      /"(?:selectedLevels|level|feedback|marks|note|private[^"]*|working[^"]*|grade|score|points|rank|weight|total)":/iu,
    );
  }
  for (const id of OBJECTION_ROUTES) {
    const objection = ROUTES.find((route) => route.id === id);
    expect(["student_owner", "signed_in"]).toContain(objection?.access);
    expect(JSON.stringify(objection?.responses)).not.toMatch(
      /"(?:selectedLevels|level|feedback|marks|note|private[^"]*|working[^"]*|grade|score|points|rank|weight|total)":/iu,
    );
  }
  for (const id of [EXERCISE_PUBLICATION_ROUTE, ASSESSMENT_PUBLICATION_ROUTE]) {
    const publication = ROUTES.find((route) => route.id === id);
    expect(publication?.access).toBe("student_owner");
    const body = JSON.stringify(publication?.responses.find(({ status }) => status === 200)?.body);
    expect(body).toMatch(/"selectedLevels"/u);
    expect(body).toMatch(/"feedback"/u);
    expect(body).not.toMatch(
      /"(?:assessment|marks|note|private[^"]*|working[^"]*|grade|score|points|rank|weight|total)":/iu,
    );
  }
});

it("lets the student rubric carry no assessment, working note or mark", () => {
  const route = ROUTES.find((r) => r.id === RUBRIC_ROUTE)!;
  expect(JSON.stringify(route.responses)).not.toMatch(
    /assessment|working|note|mark|points|score|grade/iu,
  );
});

// ARH-C1: the route for the submission the teacher saw. The comparison under the lock is in
// db/main/tests/428-assessment-expected-submission.sql and in the race tests.
const SEEN = "00000000-0000-4000-8000-000000000a01";
/** The calls of the act itself, without the session's touch that follows a successful answer. */
const acts = (spy: {
  readonly mock: { readonly calls: readonly (readonly [string, ...unknown[]])[] };
}) => spy.mock.calls.filter(([sql]) => !sql.includes("touch_current_session("));
const BOUND = { assessment: 1, note: null, expectedSubmissionId: SEEN };

it("saves a criterion for the submission the teacher saw, or for a work shown without one", async () => {
  const { one, spy, recordTeaching } = await fixture(async (sql, values) => {
    if (sql.includes("hold_shown_submission(")) {
      if (values?.[1] !== SEEN && values?.[1] !== null) throw refusal("ZD409");
      return [{}];
    }
    return [{ id: values?.[1], assessment: values?.[2], note: values?.[3] }];
  });
  const url = `${one("sources")}/submission`;
  for (const expectedSubmissionId of [SEEN, null]) {
    spy.mockClear();
    const saved = await put(url, { ...BOUND, expectedSubmissionId });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ id: "sources", assessment: 1, note: null });
    expect(acts(spy)).toEqual([
      [expect.stringContaining("hold_shown_submission("), [DOCUMENT, expectedSubmissionId]],
      [expect.stringContaining("save_working_criterion("), [DOCUMENT, "sources", 1, null]],
    ]);
  }
  expect(recordTeaching).toHaveBeenCalledTimes(2);

  spy.mockClear();
  const outdated = await put(url, { ...BOUND, expectedSubmissionId: SEEN.replace("a01", "a02") });
  expect(outdated.status).toBe(409);
  expect(await outdated.json()).toMatchObject({ code: "conflict" });
  expect(acts(spy)).toHaveLength(1);
  expect(recordTeaching).toHaveBeenCalledTimes(2);
});

it("keeps the old criterion route as it was and requires the id on the new one", async () => {
  const { one, spy } = await fixture(async () => {
    throw refusal("ZD403");
  });
  const url = `${one("sources")}/submission`;
  expect((await put(url, BOUND)).status).toBe(404);
  spy.mockClear();
  expect((await put(one("sources"), BOUND)).status).toBe(422);
  expect((await put(url, { assessment: 1, note: null })).status).toBe(422);
  expect((await put(url, { ...BOUND, expectedSubmissionId: "nije-uuid" })).status).toBe(422);
  expect(spy).not.toHaveBeenCalled();
});
