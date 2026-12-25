import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ACTION_LOG_ACTIONS,
  ACTION_LOG_ACTOR_ROLES,
  ACTION_LOG_PAGE,
  ACTION_LOG_SUBJECT_KINDS,
  ACTION_LOG_SYSTEM_JOBS,
  type ActionLogPage,
} from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import {
  ACTION_RECORD_ACTIONS,
  ACTION_RECORD_ACTOR_ROLES,
  ACTION_RECORD_SUBJECT_KINDS,
  ACTION_RECORD_SYSTEM_JOBS,
  createActionRecorder,
} from "../../log/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createActionLogRoutesFor } from "./index.ts";

// KONZ-CITANJE-SRV: the four reads of the action record through the real
// pipeline (step 8 lets every account through as an operator with a confirmed
// second factor), the real reader and the real check of the action record over
// a fake store. Main and the logs database are fakes that answer by the
// function a statement calls. Every id, name and time is invented.
const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const id = (suffix: string) => `00000000-0000-4000-8000-0000000000${suffix}`;
const VIEWER = id("a1");
const TEACHER = id("a3");
const INSTITUTION = id("e1");
const COURSE = id("f1");
const WORK = id("f2");
const FROM = "2026-12-01T00:00:00Z";
const TO = "2026-12-08T00:00:00Z";
const WINDOW = `from=${FROM}&to=${TO}`;
const AT = new Date("2026-12-02T09:00:00.000Z");

const PATHS = {
  operator: `/api/v1/ops/action-log?${WINDOW}`,
  institution: `/api/v1/institution/action-log?${WINDOW}`,
  course: `/api/v1/teacher/courses/${COURSE}/action-log?${WINDOW}`,
  own: `/api/v1/student/action-log?${WINDOW}`,
} as const;

const coded = (code: string) => Object.assign(new Error(code), { code });

/** What app.action_log_scope answers, or an error to throw. */
const scopeAnswer = vi.fn<(view: unknown, course: unknown) => unknown>();
/** What app.action_log_actor_names answers. */
const namesAnswer = vi.fn<(ids: unknown) => unknown>();
/** What public.scoped_action_records answers. */
const rowsAnswer = vi.fn<(values: readonly unknown[]) => unknown>();

/** The shown id of a work, by its own id; null when the caller may not be shown the work. */
const shown = new Map<string, string | null>();
const shownWork = (work: string) => {
  const shownId = shown.has(work) ? shown.get(work) : work;
  return shownId === null
    ? []
    : [
        Object.fromEntries([
          ["id", work],
          ["shown_id", shownId],
        ]),
      ];
};

const withActor: WithActor = (token, run) => {
  expect(token).toBe(TOKEN);
  return run({
    query: async (text: string, values?: unknown[]) => {
      const result = text.includes("app.action_log_scope(")
        ? scopeAnswer(values?.[0], values?.[1])
        : text.includes("app.action_log_actor_names(")
          ? namesAnswer(values?.[0])
          : text.includes("collaboration.shown_work_refs(")
            ? (values?.[0] as string[]).flatMap(shownWork)
            : new Error(`unexpected statement: ${text}`);
      if (result instanceof Error) throw result;
      return { rows: result } as never;
    },
  } as ActorTransaction);
};
const logs = async (text: string, values: readonly unknown[]) => {
  expect(text).toContain("public.scoped_action_records(");
  const result = rowsAnswer(values);
  if (result instanceof Error) throw result;
  return { rows: result as unknown[] };
};
const appended: unknown[] = [];
const record = createActionRecorder({ store: { append: (row) => appended.push(row) } });

let server: Running;
beforeAll(async () => {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({
      expectedOrigin: "https://ductura.example.invalid",
      operators: async () => "listed",
      secondFactor: async () => "confirmed",
    }),
    databases: createDatabases(),
    routes: createActionLogRoutesFor({ withActor }, { actionLog: logs }, { record }),
  });
});
afterAll(async () => {
  await server.close();
});
beforeEach(() => {
  scopeAnswer.mockReset();
  namesAnswer.mockReset().mockReturnValue([]);
  rowsAnswer.mockReset().mockReturnValue([]);
  appended.length = 0;
  shown.clear();
});

function get(path: string, headers: Record<string, string> = { cookie: COOKIE }) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
}

const scopeRow = (viewerRole: string, accounts: string[], subjects: string[]) => [
  { viewerId: VIEWER, viewerRole, institutionId: INSTITUTION, accounts, subjects },
];
const row = (seq: number, fields: Record<string, unknown>) => ({
  seq: String(seq),
  at: AT,
  actorKind: "account",
  actorId: TEACHER,
  actorRole: "teacher",
  systemJob: null,
  action: "work_read",
  subjectKind: "work",
  subjectId: WORK,
  requestId: null,
  sessionId: null,
  deviceLabel: null,
  ...fields,
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("the closed lists", () => {
  it("are the record's own", () => {
    expect([...ACTION_LOG_ACTIONS]).toEqual([...ACTION_RECORD_ACTIONS]);
    expect([...ACTION_LOG_ACTOR_ROLES]).toEqual([...ACTION_RECORD_ACTOR_ROLES]);
    expect([...ACTION_LOG_SYSTEM_JOBS]).toEqual([...ACTION_RECORD_SYSTEM_JOBS]);
    expect([...ACTION_LOG_SUBJECT_KINDS]).toEqual([...ACTION_RECORD_SUBJECT_KINDS]);
  });
});

describe("the administrator's view", () => {
  it("reads one page of the own institution, names the staff and records the read", async () => {
    scopeAnswer.mockReturnValue(scopeRow("institution_admin", [VIEWER, TEACHER], [INSTITUTION]));
    rowsAnswer.mockReturnValue([
      row(7, { requestId: id("c1"), sessionId: id("d3"), deviceLabel: id("8b") }),
      row(9, {
        actorKind: "system",
        actorId: null,
        actorRole: null,
        systemJob: "daily_root",
        action: "job_completed",
        subjectKind: "none",
        subjectId: null,
      }),
    ]);
    namesAnswer.mockReturnValue([
      { userId: TEACHER, givenName: "Vesna", familyName: "Izmišljena" },
    ]);
    const response = await get(PATHS.institution);
    expect(response.status).toBe(200);
    const body = (await response.json()) as ActionLogPage;
    expect(body).toEqual({
      entries: [
        {
          seq: 7,
          at: "2026-12-02T09:00:00.000Z",
          actorKind: "account",
          actorId: TEACHER,
          actorRole: "teacher",
          actorName: { givenName: "Vesna", familyName: "Izmišljena" },
          systemJob: null,
          action: "work_read",
          subjectKind: "work",
          subjectId: WORK,
          requestId: id("c1"),
          sessionId: id("d3"),
          deviceLabel: id("8b"),
        },
        {
          seq: 9,
          at: "2026-12-02T09:00:00.000Z",
          actorKind: "system",
          actorId: null,
          actorRole: null,
          actorName: null,
          systemJob: "daily_root",
          action: "job_completed",
          subjectKind: "none",
          subjectId: null,
          requestId: null,
          sessionId: null,
          deviceLabel: null,
        },
      ],
      next: null,
    });
    expect(scopeAnswer).toHaveBeenCalledWith("institution", null);
    const values = rowsAnswer.mock.calls[0]![0];
    expect(values.slice(0, 4)).toEqual(["institution", VIEWER, [VIEWER, TEACHER], [INSTITUTION]]);
    expect(values.slice(4)).toEqual(["2026-12-01T00:00:00.000Z", "2026-12-08T00:00:00.000Z", "0"]);
    expect(namesAnswer).toHaveBeenCalledWith([TEACHER]);
    await settle();
    expect(appended).toEqual([
      expect.objectContaining({
        actorId: VIEWER,
        actorRole: "institution_admin",
        action: "log_read",
        subjectKind: "institution",
        subjectId: INSTITUTION,
      }),
    ]);
  });

  it("refuses an account that is no administrator, and records nothing", async () => {
    scopeAnswer.mockReturnValue(coded("ZD403"));
    expect((await get(PATHS.institution)).status).toBe(403);
    expect(rowsAnswer).not.toHaveBeenCalled();
    await settle();
    expect(appended).toEqual([]);
  });

  it("answers 503 for a row of a student's action, never a shorter page", async () => {
    scopeAnswer.mockReturnValue(scopeRow("institution_admin", [VIEWER], [INSTITUTION]));
    rowsAnswer.mockReturnValue([row(3, {}), row(4, { actorRole: "student" })]);
    expect((await get(PATHS.institution)).status).toBe(503);
    await settle();
    expect(appended).toEqual([]);
  });

  it("answers 503 for seq out of order", async () => {
    scopeAnswer.mockReturnValue(scopeRow("institution_admin", [VIEWER], [INSTITUTION]));
    rowsAnswer.mockReturnValue([row(5, {}), row(5, {})]);
    expect((await get(PATHS.institution)).status).toBe(503);
  });
});

describe("the operator's view", () => {
  it("reads the institution's scope as the operator and records the read as the operator", async () => {
    scopeAnswer.mockReturnValue(scopeRow("operator", [VIEWER], [INSTITUTION]));
    expect((await get(PATHS.operator)).status).toBe(200);
    expect(scopeAnswer).toHaveBeenCalledWith("operator", null);
    expect(rowsAnswer.mock.calls[0]![0][0]).toBe("institution");
    await settle();
    expect(appended).toEqual([
      expect.objectContaining({ actorRole: "operator", subjectKind: "institution" }),
    ]);
  });

  it("says unauthenticated without a session", async () => {
    const response = await get(PATHS.operator, {});
    expect(response.status).toBe(401);
  });
});

describe("the administrator's view of a work", () => {
  it("has the shown id where the administrator teaches the assignment, and the work's own elsewhere", async () => {
    const elsewhere = id("f3");
    scopeAnswer.mockReturnValue(scopeRow("institution_admin", [VIEWER, TEACHER], [INSTITUTION]));
    rowsAnswer.mockReturnValue([row(1, {}), row(2, { subjectId: elsewhere })]);
    shown.set(WORK, id("0a")).set(elsewhere, null);
    const body = (await (await get(PATHS.institution)).json()) as ActionLogPage;
    expect(body.entries.map((entry) => entry.subjectId)).toEqual([id("0a"), elsewhere]);
  });
});

describe("the course's view", () => {
  it("reads the course it teaches and records the read on the course", async () => {
    scopeAnswer.mockReturnValue(scopeRow("teacher", [], [COURSE, id("a9"), WORK]));
    rowsAnswer.mockReturnValue([
      row(2, {}),
      row(3, { action: "log_read", subjectKind: "assignment", subjectId: id("a9") }),
    ]);
    const response = await get(PATHS.course);
    expect(response.status).toBe(200);
    const body = (await response.json()) as ActionLogPage;
    expect(body.entries.map((entry) => entry.subjectKind)).toEqual(["work", "assignment"]);
    expect(scopeAnswer).toHaveBeenCalledWith("course", COURSE);
    await settle();
    expect(appended).toEqual([
      expect.objectContaining({ actorRole: "teacher", subjectKind: "course", subjectId: COURSE }),
    ]);
  });

  it("is 404 for a course another teaches, of another institution or none, and for a malformed id", async () => {
    scopeAnswer.mockReturnValue(coded("ZD404"));
    expect((await get(PATHS.course)).status).toBe(404);
    expect(
      (await get(`/api/v1/teacher/courses/${COURSE.toUpperCase()}/action-log?${WINDOW}`)).status,
    ).toBe(404);
    expect((await get(`/api/v1/teacher/courses/k1/action-log?${WINDOW}`)).status).toBe(404);
    await settle();
    expect(appended).toEqual([]);
  });

  it("names a work by the id shown to the teacher, and leaves out one that may not be shown", async () => {
    const hidden = id("f3");
    scopeAnswer.mockReturnValue(scopeRow("teacher", [], [COURSE, WORK, hidden]));
    // The row left out makes room for the first one of the next page.
    rowsAnswer.mockImplementation((values) =>
      values[6] === "0"
        ? [
            ...Array.from({ length: ACTION_LOG_PAGE - 1 }, (_, index) => row(index + 1, {})),
            row(ACTION_LOG_PAGE, { subjectId: hidden }),
          ]
        : [row(ACTION_LOG_PAGE + 1, {}), row(ACTION_LOG_PAGE + 2, {})],
    );
    shown.set(WORK, id("0a")).set(hidden, null);
    const text = await (await get(PATHS.course)).text();
    const body = JSON.parse(text) as ActionLogPage;
    expect(new Set(body.entries.map((entry) => entry.subjectId))).toEqual(new Set([id("0a")]));
    expect(body.entries).toHaveLength(ACTION_LOG_PAGE);
    expect(body.next).toBe(ACTION_LOG_PAGE + 1);
    expect(text).not.toContain(WORK);
    expect(text).not.toContain(hidden);
  });

  it("answers 503 for a row with a request id or a refusal", async () => {
    scopeAnswer.mockReturnValue(scopeRow("teacher", [], [COURSE, WORK]));
    rowsAnswer.mockReturnValue([row(2, { requestId: id("c1") })]);
    expect((await get(PATHS.course)).status).toBe(503);
    rowsAnswer.mockReturnValue([row(2, { action: "access_denied" })]);
    expect((await get(PATHS.course)).status).toBe(503);
  });
});

describe("the own view", () => {
  it("reads itself, leaves another student unnamed and records nothing", async () => {
    scopeAnswer.mockReturnValue(scopeRow("own", [VIEWER], [id("d1"), WORK]));
    rowsAnswer.mockReturnValue([
      row(1, {
        actorId: VIEWER,
        actorRole: "student",
        action: "login_succeeded",
        subjectKind: "session",
        subjectId: id("d1"),
        sessionId: id("d1"),
      }),
      row(2, { actorId: null, actorRole: "student" }),
      row(3, {}),
    ]);
    namesAnswer.mockReturnValue([
      { userId: TEACHER, givenName: "Vesna", familyName: "Izmišljena" },
    ]);
    const response = await get(PATHS.own);
    expect(response.status).toBe(200);
    const body = (await response.json()) as ActionLogPage;
    expect(
      body.entries.map((entry) => [entry.actorId, entry.actorName?.givenName ?? null]),
    ).toEqual([
      [VIEWER, null],
      [null, null],
      [TEACHER, "Vesna"],
    ]);
    expect(namesAnswer).toHaveBeenCalledWith([TEACHER]);
    await settle();
    expect(appended).toEqual([]);
  });

  it("answers 503 for another's device label in the own view", async () => {
    scopeAnswer.mockReturnValue(scopeRow("own", [VIEWER], [WORK]));
    rowsAnswer.mockReturnValue([row(3, { deviceLabel: id("8c") })]);
    expect((await get(PATHS.own)).status).toBe(503);
  });

  it("answers 503 when the database would name another student", async () => {
    scopeAnswer.mockReturnValue(scopeRow("own", [VIEWER], [WORK]));
    rowsAnswer.mockReturnValue([row(2, { actorId: id("b2"), actorRole: "student" })]);
    expect((await get(PATHS.own)).status).toBe(503);
  });

  it("answers 503 for a name the database gives unasked", async () => {
    scopeAnswer.mockReturnValue(scopeRow("own", [VIEWER], [WORK]));
    rowsAnswer.mockReturnValue([row(3, {})]);
    namesAnswer.mockReturnValue([{ userId: id("b9"), givenName: "Netko", familyName: "Drugi" }]);
    expect((await get(PATHS.own)).status).toBe(503);
  });

  it("answers 503 for a scope of another view", async () => {
    scopeAnswer.mockReturnValue(scopeRow("institution_admin", [VIEWER], [WORK]));
    expect((await get(PATHS.own)).status).toBe(503);
  });
});

describe("what every route refuses before reading", () => {
  it.each(Object.entries(PATHS))("%s: 401 without a session", async (view, path) => {
    const response = await get(path, {});
    expect(response.status).toBe(401);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe(view === "operator" ? "unauthenticated" : "unauthorized");
    expect(scopeAnswer).not.toHaveBeenCalled();
  });

  it.each([
    ["a window of more than 31 days", "from=2026-11-01T00:00:00Z&to=2026-12-02T00:00:01Z"],
    ["an empty window", `from=${FROM}&to=${FROM}`],
    ["a repeated key", `from=${FROM}&to=${TO}&to=${TO}`],
    ["an unknown key", `${WINDOW}&studentId=${VIEWER}`],
    ["no window", ""],
    ["a day not of the calendar", "from=2026-02-30T00:00:00Z&to=2026-03-02T00:00:00Z"],
  ])("422 for %s, reading nothing", async (_why, query) => {
    for (const path of Object.values(PATHS)) {
      const response = await get(`${path.split("?")[0]}?${query}`);
      expect(response.status).toBe(422);
    }
    expect(scopeAnswer).not.toHaveBeenCalled();
  });

  it("takes a window of exactly 31 days", async () => {
    scopeAnswer.mockReturnValue(scopeRow("own", [VIEWER], []));
    const response = await get(
      "/api/v1/student/action-log?from=2026-11-01T00:00:00Z&to=2026-12-02T00:00:00Z",
    );
    expect(response.status).toBe(200);
  });

  it("refuses a cross-site read", async () => {
    const response = await get(PATHS.own, { cookie: COOKIE, "sec-fetch-site": "cross-site" });
    expect(response.status).toBe(403);
  });
});
