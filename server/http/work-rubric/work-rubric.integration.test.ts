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

import { createWorkRubricRoutesFor, gradeActionOf } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

// SRV-V17-RUBRIC-LEVEL: the HTTP edge of the teacher's marks of a level per criterion of the
// assignment's rubric on a work. The database is a stand-in that answers as the RPCs do; the
// rules themselves are in db/main/tests/251-work-rubric-level.sql.
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "F".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const DEFAULT_IDS = ["topic", "structure", "sources", "method", "language", "formatting"];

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
    routes: createWorkRubricRoutesFor({ withActor: withRefs(withActor) }, recordTeaching),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/teacher/works/${DOCUMENT}/rubric`;
  return { list: base, one: (id: string) => `${base}/${id}`, spy, recordTeaching };
}

const put = (url: string, body: unknown, headers: Record<string, string> = HEADERS) =>
  fetch(url, { method: "PUT", headers, body: JSON.stringify(body) });
const refusal = (code: string) => Object.assign(new Error("refused"), { code });
type Marks = Record<string, [number | null, string | null]>;
const rows = (ids: string[], version: number, set: Marks = {}) =>
  ids.map((id) => ({
    version,
    id,
    level: set[id]?.[0] ?? null,
    note: set[id]?.[1] ?? null,
  }));

it("reads the marks of the latest version in order and saves, replaces and clears one", async () => {
  const state: Marks = {};
  const { list, one, spy, recordTeaching } = await fixture(async (sql, values) => {
    if (sql.includes("pg_advisory_xact_lock(")) return [{}];
    if (sql.includes("list_work_rubric(")) {
      const all = rows(["tema", "ton"], 3, state);
      return sql.includes("WHERE criterion_id") ? all.filter((r) => r.id === values?.[1]) : all;
    }
    state[String(values?.[1])] = [values?.[2] as number | null, values?.[3] as string | null];
    return [{ version: 3, id: values?.[1], level: values?.[2], note: values?.[3] }];
  });
  const first = await fetch(list, { headers: { cookie: COOKIE } });
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual({
    rubricVersion: 3,
    marks: [
      { criterionId: "tema", level: null, note: null },
      { criterionId: "ton", level: null, note: null },
    ],
  });
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("list_work_rubric("), [DOCUMENT]);

  const saved = await put(one("ton"), { level: 2, note: "Izmišljena napomena." });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({
    criterionId: "ton",
    level: 2,
    note: "Izmišljena napomena.",
  });
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("save_work_rubric_mark("), [
    DOCUMENT,
    "ton",
    2,
    "Izmišljena napomena.",
  ]);
  const zero = await put(one("tema"), { level: 0, note: null });
  expect((await zero.json()) as object).toMatchObject({ criterionId: "tema", level: 0 });
  const reread = (await (await fetch(list, { headers: { cookie: COOKIE } })).json()) as {
    marks: { criterionId: string; level: number | null }[];
  };
  expect(reread.marks.map((m) => m.level)).toEqual([0, 2]);

  const cleared = await put(one("ton"), { level: null, note: null });
  expect(await cleared.json()).toEqual({ criterionId: "ton", level: null, note: null });

  // KONZ-NASTAVA-SRV: a first level is a grade given, its removal a grade changed; the
  // level read before the save is the author's, in the save's own transaction.
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("WHERE criterion_id = $2"), [
    DOCUMENT,
    "ton",
  ]);
  // The lock of the author, work and criterion comes before the read of the level before.
  const calls = spy.mock.calls.map(([sql]) => sql);
  const lockAt = calls.findIndex((sql) => sql.includes("pg_advisory_xact_lock("));
  expect(lockAt).toBeGreaterThan(-1);
  expect(calls[lockAt + 1]).toContain("WHERE criterion_id = $2");
  expect(spy.mock.calls[lockAt]?.[1]).toEqual([DOCUMENT, "ton"]);
  expect(recordTeaching.mock.calls.map((call) => call.slice(2))).toEqual([
    ["grade_given", "work", DOCUMENT],
    ["grade_given", "work", DOCUMENT],
    ["grade_changed", "work", DOCUMENT],
  ]);
  expect(recordTeaching.mock.calls[0]?.[0]).toBe(TOKEN);
});

it("records a grade given for a first level, a change for another or none, and no grade for a note", () => {
  expect(gradeActionOf(null, 1)).toBe("grade_given");
  expect(gradeActionOf(1, 2)).toBe("grade_changed");
  expect(gradeActionOf(0, null)).toBe("grade_changed");
  expect(gradeActionOf(2, 2)).toBeNull();
  expect(gradeActionOf(null, null)).toBeNull();
});

it("reads the six default criteria at version 0 while no rubric is set", async () => {
  const { list } = await fixture(async () => rows(DEFAULT_IDS, 0));
  const body = (await (await fetch(list, { headers: { cookie: COOKIE } })).json()) as {
    rubricVersion: number;
    marks: { criterionId: string }[];
  };
  expect(body.rubricVersion).toBe(0);
  expect(body.marks.map((m) => m.criterionId)).toEqual(DEFAULT_IDS);
});

it("answers the same 404 for the student, another teacher, an unknown work and criterion", async () => {
  const { list, one, spy } = await fixture(async () => {
    throw refusal("ZD403");
  });
  expect((await fetch(list, { headers: { cookie: COOKIE } })).status).toBe(404);
  expect((await put(one("ton"), { level: 1, note: null })).status).toBe(404);
  // A criterion id that is no id at all never reaches the database.
  const before = spy.mock.calls.length;
  expect((await put(one("Ocjena!"), { level: 1, note: null })).status).toBe(404);
  expect(spy.mock.calls.length).toBe(before);
  // A malformed work id is the same 404.
  const base = list.replace(DOCUMENT, "%20");
  expect((await fetch(base, { headers: { cookie: COOKIE } })).status).toBe(404);
});

it("refuses before the database: no session, wrong body, level 3, blank note", async () => {
  const { list, one, spy } = await fixture(async () => rows(DEFAULT_IDS, 0));
  expect((await fetch(list)).status).toBe(401);
  expect(
    (
      await put(
        one("topic"),
        { level: 1, note: null },
        { origin: ORIGIN, "content-type": "application/json" },
      )
    ).status,
  ).toBe(401);
  expect((await put(one("topic"), { level: 3, note: null })).status).toBe(422);
  expect((await put(one("topic"), { level: 1 })).status).toBe(422);
  expect((await put(one("topic"), { level: 1, note: null, points: 5 })).status).toBe(422);
  expect((await put(one("topic"), { level: 1, note: "   " })).status).toBe(422);
  expect((await put(one("topic"), { level: 1, note: "a‮b" })).status).toBe(422);
  expect(spy).not.toHaveBeenCalled();
});

it("maps database refusals and malformed answers", async () => {
  let mode = "ZD422";
  const { list, one, recordTeaching } = await fixture(async (sql) => {
    if (mode === "empty" && sql.includes("list_")) return [];
    if (mode === "mixed" && sql.includes("list_")) {
      return [...rows(["tema"], 1), ...rows(["ton"], 2)];
    }
    if (mode === "duplicate" && sql.includes("list_")) return rows(["tema", "tema"], 1);
    if (mode === "other" && sql.includes("save_")) return rows(["ton"], 1);
    throw refusal(mode);
  });
  expect((await put(one("topic"), { level: 1, note: null })).status).toBe(422);
  mode = "ZD401";
  expect((await fetch(list, { headers: { cookie: COOKIE } })).status).toBe(401);
  for (const bad of ["empty", "mixed", "duplicate"]) {
    mode = bad;
    expect((await fetch(list, { headers: { cookie: COOKIE } })).status).toBe(503);
  }
  mode = "other";
  expect((await put(one("topic"), { level: 1, note: null })).status).toBe(503);
  mode = "XX000";
  expect((await put(one("topic"), { level: 1, note: null })).status).toBe(503);
  // A refused or failed save is no action of teaching.
  expect(recordTeaching).not.toHaveBeenCalled();
});

it("reads only the current definition on the exercise publication route", async () => {
  const criterion = {
    id: "tema",
    title: "Izmišljena tema",
    levels: ["Niže", "Srednje", "Više"].map((label) => ({ label, descriptor: "" })),
  };
  let mode = "ready";
  const { list, spy } = await fixture(async () => {
    if (mode === "ZD401" || mode === "ZD403") throw refusal(mode);
    if (mode === "unsafe") {
      return [{ version: 1, criteria: [{ ...criterion, note: "Izmišljena privatna bilješka." }] }];
    }
    return [
      { version: 1, criteria: [criterion], marks: [], note: "Izmišljena privatna bilješka." },
    ];
  });
  const url = list + "-publication/definition";
  expect((await fetch(url)).status).toBe(401);
  expect(spy).not.toHaveBeenCalled();
  const read = () => fetch(url, { headers: { cookie: COOKIE } });
  const success = await read();
  expect(success.status).toBe(200);
  expect(success.headers.get("cache-control")).toBe("no-store");
  expect(await success.json()).toEqual({ version: 1, criteria: [criterion] });
  expect(spy).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("read_exercise_rubric_definition("),
    [DOCUMENT],
  );

  mode = "ZD401";
  expect((await read()).status).toBe(401);
  mode = "ZD403";
  expect((await read()).status).toBe(404);
  mode = "unsafe";
  const unsafe = await read();
  expect(unsafe.status).toBe(503);
  expect(await unsafe.text()).not.toContain("Izmišljena privatna bilješka.");
});

it("keeps private marks out of every student-facing and export contract", () => {
  const ids = [
    "teacher.work-rubric.get",
    "teacher.work-rubric-mark.put",
    "teacher.work-rubric-mark-for-submission.put",
    "teacher.work-rubric-mark-for-draft.put",
  ];
  const found = ROUTES.filter((route) => !ids.includes(route.id))
    .filter((route) => route.access !== "course_teacher" && route.access !== "teacher")
    .filter((route) =>
      /rubricVersion|criterionId|work-rubric/iu.test(
        JSON.stringify([route.responses, route.request]),
      ),
    )
    .map((route) => route.id);
  // NF-N-PRIGOVOR-SRV: the student's objection names one published criterion (criterionId) of
  // the latest publication; it carries no level, mark, note or author.
  const objections = ["student.assessment-objections.get", "student.assessment-objection.post"];
  // OC-7: the student's published grade names the number of the rubric version it was given by;
  // it carries no criterion, level, mark, note or author.
  const GRADE = "student.work-grade.get";
  // OC-54: a question for the discussion names the criterion the teacher linked it to (version,
  // id, title); it carries no level, mark, note or author. That the student gets it only while
  // they read that rubric is held by db/main/tests/531 and server/http/work-interview.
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
    "student.exercise-rubric-publication.get",
    "student.assessment-publication.get",
    GRADE,
    COMMENTS,
    ...interview,
    ...objections,
  ]);
  const gradeRoute = ROUTES.find((route) => route.id === GRADE);
  expect(gradeRoute?.access).toBe("student_owner");
  expect(JSON.stringify(gradeRoute?.responses)).not.toMatch(
    /"(?:selectedLevels|level|criteri[^"]*|marks|note|private[^"]*|score|rank|weight|total|author[^"]*)":/iu,
  );
  // OC-22: a comment names the criterion a teacher linked its thread to (version, id, title), and
  // no level, mark, points or grade; what the student gets of it is held by db/main/tests/574.
  const comments = ROUTES.find((route) => route.id === COMMENTS);
  expect(comments?.access).toBe("owner_or_course_teacher");
  expect(JSON.stringify(comments?.responses)).not.toMatch(
    /"(?:selectedLevels|level|marks|note|private[^"]*|grade|score|points|rank|weight|total)":/iu,
  );
  for (const id of interview) {
    const route = ROUTES.find((candidate) => candidate.id === id);
    expect(route?.access).toBe("owner_or_course_teacher");
    expect(JSON.stringify(route?.responses)).not.toMatch(
      /"(?:selectedLevels|level|marks|note|private[^"]*|grade|score|points|rank|weight|total|author[^"]*)":/iu,
    );
  }
  for (const id of objections) {
    const objection = ROUTES.find((route) => route.id === id);
    expect(objection?.access).toBe("student_owner");
    expect(JSON.stringify(objection?.responses)).not.toMatch(
      /"(?:selectedLevels|level|marks|note|private[^"]*|grade|score|points|rank|weight|total|author[^"]*)":/iu,
    );
  }
  for (const id of found.filter(
    (routeId) =>
      routeId !== GRADE &&
      routeId !== COMMENTS &&
      !interview.includes(routeId) &&
      !objections.includes(routeId),
  )) {
    const publication = ROUTES.find((route) => route.id === id);
    expect(publication?.access).toBe("student_owner");
    const publicSchema = JSON.stringify(
      publication?.responses.find(({ status }) => status === 200)?.body,
    );
    expect(publicSchema).toMatch(/"selectedLevels"/u);
    expect(publicSchema).toMatch(/"feedback"/u);
    expect(publicSchema).not.toMatch(
      /"(?:marks|note|private[^"]*|grade|score|points|rank|weight|total|author[^"]*)":/iu,
    );
  }
  for (const id of ids)
    expect(ROUTES.find((route) => route.id === id)?.access).toBe("course_teacher");
});

it("carries no number, sum, grade or rank in the answers", () => {
  for (const route of ROUTES.filter((r) => r.id.startsWith("teacher.work-rubric"))) {
    expect(JSON.stringify(route.responses)).not.toMatch(/points|score|grade|sum|rank|weight/iu);
  }
});

// ARH-C1: the mark bound to the submission the teacher saw. The comparison under the lock is in
// db/main/tests/428-assessment-expected-submission.sql and in the race test on two connections.
const SEEN = "00000000-0000-4000-8000-000000000a01";
const BOUND = { level: 2, note: null, expectedSubmissionId: SEEN };
const saves = (spy: { mock: { calls: readonly (readonly unknown[])[] } }) =>
  spy.mock.calls.filter(([sql]) => String(sql).includes("save_work_rubric_mark"));

const boundAnswers: Query = async (sql, values) => {
  if (sql.includes("pg_advisory_xact_lock(")) return [{}];
  if (sql.includes("list_work_rubric(")) {
    const all = rows(["tema", "ton"], 3);
    return sql.includes("WHERE criterion_id") ? all.filter((r) => r.id === values?.[1]) : all;
  }
  return [{ version: 3, id: values?.[2], level: values?.[3], note: values?.[4] }];
};

it("saves a mark for the submission the teacher saw and refuses another one with 409", async () => {
  const { one, spy, recordTeaching } = await fixture(async (sql, values) => {
    if (sql.includes("save_work_rubric_mark") && values?.[1] !== SEEN) throw refusal("ZD409");
    return boundAnswers(sql, values);
  });
  const url = `${one("ton")}/submission`;
  const saved = await put(url, BOUND);
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ criterionId: "ton", level: 2, note: null });
  expect(saves(spy)).toEqual([
    [
      expect.stringContaining("save_work_rubric_mark_for_submission("),
      [DOCUMENT, SEEN, "ton", 2, null],
    ],
  ]);
  expect(recordTeaching).toHaveBeenCalledTimes(1);

  const outdated = await put(url, { ...BOUND, expectedSubmissionId: SEEN.replace("a01", "a02") });
  expect(outdated.status).toBe(409);
  expect(await outdated.json()).toMatchObject({ code: "conflict" });
  expect(recordTeaching).toHaveBeenCalledTimes(1);
});

it("keeps the old route as it was and refuses a bound mark without the relation or the id", async () => {
  const { one, spy } = await fixture(async () => {
    throw refusal("ZD403");
  });
  const url = `${one("ton")}/submission`;
  expect((await put(url, BOUND)).status).toBe(404);
  const before = spy.mock.calls.length;
  expect((await put(one("ton"), BOUND)).status).toBe(422);
  expect((await put(url, { level: 2, note: null })).status).toBe(422);
  expect((await put(url, { ...BOUND, expectedSubmissionId: "nije-uuid" })).status).toBe(422);
  expect(spy.mock.calls.length).toBe(before);
});

// ARH-C1: the request key of a mark. That a taken key is never written again is in
// db/main/tests/436-request-key.sql and in the race test on two connections.
const KEY = "00000000-0000-4000-8000-00000000AB01";

// The marks as the database keeps them: a taken key writes nothing and the list gives what is stored.
function keyedMarks() {
  const taken = new Set<unknown>();
  let stored = rows(["tema", "ton"], 3);
  const query: Query = async (sql, values) => {
    if (sql.includes("list_work_rubric(")) return stored.filter((r) => r.id === values?.[1]);
    if (!sql.includes("save_work_rubric_mark_with_key(")) return boundAnswers(sql, values);
    const [, key, , id, level, note] = values ?? [];
    const written = !taken.has(key);
    taken.add(key);
    if (written)
      stored = stored.map((r) =>
        r.id === id ? { ...r, level: level as number | null, note: note as string | null } : r,
      );
    return [{ written }];
  };
  const drop = (id: string) => (stored = stored.filter((r) => r.id !== id));
  return { query, drop };
}

it("answers a repeated mark as the first one and records the teaching action once", async () => {
  const { one, spy, recordTeaching } = await fixture(keyedMarks().query);
  const url = `${one("ton")}/submission`;
  const first = await put(url, { ...BOUND, requestKey: KEY });
  const again = await put(url, { ...BOUND, requestKey: KEY.toLowerCase() });
  expect([first.status, again.status]).toEqual([200, 200]);
  const answer = await first.json();
  expect(answer).toEqual({ criterionId: "ton", level: 2, note: null });
  expect(await again.json()).toEqual(answer);
  const call = [
    expect.stringContaining("save_work_rubric_mark_with_key("),
    [DOCUMENT, KEY.toLowerCase(), SEEN, "ton", 2, null],
  ];
  expect(saves(spy)).toEqual([call, call]);
  expect(recordTeaching).toHaveBeenCalledTimes(1);
});

it("answers a repeat with the mark stored now, and 404 once the criterion has left the rubric", async () => {
  const marks = keyedMarks();
  const { one, recordTeaching } = await fixture(marks.query);
  const url = `${one("ton")}/submission`;
  const other = KEY.replace("AB01", "AB02");
  await put(url, { ...BOUND, requestKey: KEY });
  await put(url, { ...BOUND, level: 1, note: "Kratko.", requestKey: other });
  const again = await put(url, { ...BOUND, requestKey: KEY });
  expect(again.status).toBe(200);
  expect(await again.json()).toEqual({ criterionId: "ton", level: 1, note: "Kratko." });
  marks.drop("ton");
  expect((await put(url, { ...BOUND, requestKey: KEY })).status).toBe(404);
  expect(recordTeaching).toHaveBeenCalledTimes(2);
});

it("refuses a key taken for other content with 409, a bad key and a key on the old route", async () => {
  const { one, spy, recordTeaching } = await fixture(async (sql, values) => {
    if (sql.includes("save_work_rubric_mark")) throw refusal("ZD409");
    return boundAnswers(sql, values);
  });
  const url = `${one("ton")}/submission`;
  const other = await put(url, { ...BOUND, requestKey: KEY });
  expect(other.status).toBe(409);
  expect(await other.json()).toMatchObject({ code: "conflict" });
  const before = spy.mock.calls.length;
  expect((await put(url, { ...BOUND, requestKey: "nije-uuid" })).status).toBe(422);
  expect((await put(one("ton"), { level: 2, note: null, requestKey: KEY })).status).toBe(422);
  expect(spy.mock.calls.length).toBe(before);
  expect(recordTeaching).not.toHaveBeenCalled();
});

it("publishes the exercise rubric only for the submission the teacher saw", async () => {
  const { list, spy } = await fixture(async (sql) => {
    if (sql.includes("hold_shown_submission(")) throw refusal("ZD409");
    throw refusal("ZD403");
  });
  const url = list.replace(/rubric$/u, "rubric-publication");
  const input = {
    rubricVersion: 1,
    selectedLevels: [{ criterionId: "ton", level: 2 }],
    feedback: null,
  };
  for (const expectedSubmissionId of [SEEN, null]) {
    spy.mockClear();
    const outdated = await put(url, { ...input, expectedSubmissionId });
    expect(outdated.status).toBe(409);
    expect(await outdated.json()).toMatchObject({ code: "conflict" });
    expect(spy.mock.calls).toEqual([
      [expect.stringContaining("hold_shown_submission("), [DOCUMENT, expectedSubmissionId]],
    ]);
  }
  spy.mockClear();
  expect((await put(url, input)).status).toBe(404); // names no submission: as before
  expect(spy.mock.calls.some(([sql]) => sql.includes("hold_shown_submission("))).toBe(false);
  spy.mockClear();
  expect((await put(url, { ...input, expectedSubmissionId: "nije-uuid" })).status).toBe(422);
  expect(spy).not.toHaveBeenCalled();
});

it("refuses a grade that expects no submission with 409, and with an id as well with 422", async () => {
  const { list, spy } = await fixture(async (sql, values) => {
    if (sql.includes("put_work_grade_for_submission(") && values?.[1] === null) {
      throw refusal("ZD409");
    }
    return [];
  });
  const url = list.replace(/rubric$/u, "grade");
  const input = { grade: "4", reason: null, publish: false };
  const refused = await put(url, { ...input, expectedNoSubmission: true });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ code: "conflict" });
  spy.mockClear();
  const both = { ...input, expectedNoSubmission: true, expectedSubmissionId: SEEN };
  expect((await put(url, both)).status).toBe(422);
  expect((await put(url, { ...input, expectedNoSubmission: false })).status).toBe(422);
  expect(spy).not.toHaveBeenCalled();
});

// ARH-S9b: the comparison and the key are tested in db/main/tests/493-request-key-assessment-publication.sql.
const PUBLICATION = "00000000-0000-4000-8000-000000000c01";
const INPUT = {
  rubricVersion: 3,
  selectedLevels: [{ criterionId: "ton", level: 2 }],
  feedback: "Izmišljeno obrazloženje.",
};
const publications = (spy: { mock: { calls: readonly (readonly unknown[])[] } }) =>
  spy.mock.calls.filter(([sql]) => String(sql).includes("publish_assessment"));
const postJson = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: HEADERS, body: JSON.stringify(body) });
const publicationAnswer: Query = async (sql) =>
  sql.includes("publish_assessment")
    ? [
        {
          id: PUBLICATION,
          version: INPUT.rubricVersion,
          levels: INPUT.selectedLevels,
          feedback: INPUT.feedback,
          replaces: null,
          published: new Date("2026-12-22T08:00:00.000Z"),
        },
      ]
    : [];

it("passes the publication the teacher saw and the request key to the database", async () => {
  const { list, spy } = await fixture(publicationAnswer);
  const url = list.replace(/rubric$/u, "assessment-publication");
  const content = [INPUT.rubricVersion, JSON.stringify(INPUT.selectedLevels), INPUT.feedback];
  const key = KEY.toLowerCase();
  const cases = [
    [{}, "publish_assessment(", []],
    [{ expectedPublicationId: PUBLICATION }, "_expecting(", [false, null, true, PUBLICATION]],
    [{ expectedPublicationId: null }, "_expecting(", [false, null, true, null]],
    [{ requestKey: KEY }, "_with_key(", [key, false, null, false, null]],
    [
      { requestKey: KEY, expectedSubmissionId: SEEN, expectedPublicationId: PUBLICATION },
      "_with_key(",
      [key, true, SEEN, true, PUBLICATION],
    ],
  ] as const;
  for (const [extra, name, values] of cases) {
    spy.mockClear();
    const answer = await postJson(url, { ...INPUT, ...extra });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({
      ...INPUT,
      id: PUBLICATION,
      replaces: null,
      publishedAt: "2026-12-22T08:00:00.000Z",
    });
    expect(publications(spy)).toEqual([
      [expect.stringContaining(name), [DOCUMENT, ...values, ...content]],
    ]);
  }
});

it("answers 409 for another publication or a taken key, and 422 for a bad id or key", async () => {
  const { list, spy } = await fixture(async (sql) => {
    if (sql.includes("publish_assessment")) throw refusal("ZD409");
    return [];
  });
  const url = list.replace(/rubric$/u, "assessment-publication");
  for (const extra of [{ expectedPublicationId: null }, { requestKey: KEY }]) {
    const refused = await postJson(url, { ...INPUT, ...extra });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "conflict" });
  }
  spy.mockClear();
  for (const extra of [{ expectedPublicationId: "nije-uuid" }, { requestKey: "nije-uuid" }]) {
    expect((await postJson(url, { ...INPUT, ...extra })).status).toBe(422);
  }
  expect(spy).not.toHaveBeenCalled();
});
