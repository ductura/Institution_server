import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ACTION_LOG_EXPORT_COLUMNS, ACTION_LOG_EXPORT_MAX } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createActionRecorder } from "../../log/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { exportWindowOf } from "./export.ts";
import { createActionLogRoutesFor } from "./index.ts";

// PRAVO-ZAPISNIK-IZVADAK: the administrator's extract of the action record
// through the real pipeline, the real reader and the real check of the
// record, over fakes of main and the logs database that answer by the
// function a statement calls. Every id, name and time is invented.
const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const id = (suffix: string) => `00000000-0000-4000-8000-0000000000${suffix}`;
const VIEWER = id("a1");
const TEACHER = id("a3");
const INSTITUTION = id("e1");
const WORK = id("f2");
const FROM = "2026-12-01T00:00:00Z";
const TO = "2026-12-08T00:00:00Z";
const PATH = `/api/v1/institution/action-log/export?from=${FROM}&to=${TO}&format=csv`;
const AT = new Date("2026-12-02T09:00:00.000Z");
const HEADER = ACTION_LOG_EXPORT_COLUMNS.join(";");

const coded = (code: string) => Object.assign(new Error(code), { code });

const scopeAnswer = vi.fn<(view: unknown, course: unknown) => unknown>();
const namesAnswer = vi.fn<(ids: unknown) => unknown>();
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
  scopeAnswer.mockReset().mockReturnValue([
    {
      viewerId: VIEWER,
      viewerRole: "institution_admin",
      institutionId: INSTITUTION,
      accounts: [VIEWER, TEACHER],
      subjects: [INSTITUTION],
    },
  ]);
  namesAnswer.mockReset().mockReturnValue([]);
  rowsAnswer.mockReset().mockReturnValue([]);
  appended.length = 0;
  shown.clear();
});

function get(path: string, headers: Record<string, string> = { cookie: COOKIE }) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
}

const row = (seq: number, fields: Record<string, unknown> = {}) => ({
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
/** A full page of 1000 rows after the seq `after`. */
const fullPage = (after: number) => Array.from({ length: 1000 }, (_, i) => row(after + i + 1));
const afterOf = (values: readonly unknown[]) => Number(values[6]);
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("the administrator's extract", () => {
  it("names a work by the id shown to the administrator, on every page", async () => {
    rowsAnswer.mockImplementation((values) => (afterOf(values) === 0 ? fullPage(0) : [row(1001)]));
    namesAnswer.mockReturnValue([
      { userId: TEACHER, givenName: "Vesna", familyName: "Izmišljena" },
    ]);
    shown.set(WORK, id("0a"));
    const text = await (await get(PATH)).text();
    expect(text.split(`;work;${id("0a")};`)).toHaveLength(1 + 1001);
    expect(text).not.toContain(WORK);
  });

  it("writes every page of the window as one CSV and records it once", async () => {
    rowsAnswer.mockImplementation((values) =>
      afterOf(values) === 0
        ? fullPage(0)
        : [
            row(1001, { requestId: id("c1"), sessionId: id("d3"), deviceLabel: id("8b") }),
            row(1002, {
              actorKind: "system",
              actorId: null,
              actorRole: null,
              systemJob: "daily_root",
              action: "job_completed",
              subjectKind: "none",
              subjectId: null,
            }),
          ],
    );
    namesAnswer.mockReturnValue([
      { userId: TEACHER, givenName: "Vesna", familyName: "Izmišljena" },
    ]);
    const response = await get(PATH);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="zapisnik-radnji-2026-12-01-2026-12-08.csv"',
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = new TextDecoder().decode(bytes).split("\r\n");
    expect(lines[0]).toBe(HEADER);
    expect(lines).toHaveLength(1 + 1002 + 1);
    expect(lines.at(-1)).toBe("");
    expect(lines[1]).toBe(
      `1;2026-12-02T09:00:00.000Z;account;${TEACHER};teacher;Vesna;Izmišljena;;work_read;work;${WORK};;;`,
    );
    expect(lines[1001]).toBe(
      `1001;2026-12-02T09:00:00.000Z;account;${TEACHER};teacher;Vesna;Izmišljena;;work_read;work;${WORK};${id("c1")};${id("d3")};${id("8b")}`,
    );
    expect(lines[1002]).toBe(
      "1002;2026-12-02T09:00:00.000Z;system;;;;;daily_root;job_completed;none;;;;",
    );
    // The second page starts after the last seq of the first; both read the institution's view.
    expect(rowsAnswer.mock.calls.map(([values]) => afterOf(values))).toEqual([0, 1000]);
    expect(rowsAnswer.mock.calls[0]![0].slice(0, 4)).toEqual([
      "institution",
      VIEWER,
      [VIEWER, TEACHER],
      [INSTITUTION],
    ]);
    expect(scopeAnswer).toHaveBeenCalledTimes(1);
    expect(scopeAnswer).toHaveBeenCalledWith("institution", null);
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

  it("is the header row alone for an empty window", async () => {
    const response = await get(PATH);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(`${HEADER}\r\n`);
    expect(rowsAnswer).toHaveBeenCalledTimes(1);
    expect(namesAnswer).not.toHaveBeenCalled();
  });

  it("guards a name a spreadsheet would read as a formula and quotes a separator", async () => {
    rowsAnswer.mockReturnValue([row(3)]);
    namesAnswer.mockReturnValue([
      { userId: TEACHER, givenName: "=SUM(A1)", familyName: "Ana;Iva" },
    ]);
    const text = await (await get(PATH)).text();
    expect(text.split("\r\n")[1]).toContain(`;teacher;'=SUM(A1);"Ana;Iva";;work_read;`);
  });

  it("is 503 for an action taken as a student, which the institution's view never holds", async () => {
    rowsAnswer.mockReturnValue([
      row(4, {
        actorRole: "student",
        subjectKind: "account",
        subjectId: TEACHER,
        action: "login_succeeded",
      }),
    ]);
    expect((await get(PATH)).status).toBe(503);
    expect(namesAnswer).not.toHaveBeenCalled();
    await settle();
    expect(appended).toEqual([]);
  });
});

describe("refusals", () => {
  it("is 401 without a session, 403 cross-site, and reads nothing", async () => {
    expect((await get(PATH, {})).status).toBe(401);
    expect((await get(PATH, { cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(scopeAnswer).not.toHaveBeenCalled();
    expect(rowsAnswer).not.toHaveBeenCalled();
  });

  it("is 403 for an account that is not a confirmed administrator, unrecorded", async () => {
    scopeAnswer.mockReturnValue(coded("ZD403"));
    const response = await get(PATH);
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code: string }).code).toBe("forbidden");
    expect(rowsAnswer).not.toHaveBeenCalled();
    await settle();
    expect(appended).toEqual([]);
  });

  it.each([
    ["no format", `/api/v1/institution/action-log/export?from=${FROM}&to=${TO}`],
    ["xlsx", `/api/v1/institution/action-log/export?from=${FROM}&to=${TO}&format=xlsx`],
    [
      "a window over 31 days",
      `/api/v1/institution/action-log/export?from=${FROM}&to=2027-01-02T00:00:00Z&format=csv`,
    ],
    [
      "from not before to",
      `/api/v1/institution/action-log/export?from=${TO}&to=${FROM}&format=csv`,
    ],
    ["a page cursor", `${PATH}&after=5`],
    ["a repeated key", `${PATH}&format=csv`],
  ])("is 422 invalid_input for %s and reads nothing", async (_name, path) => {
    const response = await get(path);
    expect(response.status).toBe(422);
    expect(((await response.json()) as { code: string }).code).toBe("invalid_input");
    expect(scopeAnswer).not.toHaveBeenCalled();
  });

  it(`is 422 too_large past ${ACTION_LOG_EXPORT_MAX} entries, unrecorded`, async () => {
    rowsAnswer.mockImplementation((values) => fullPage(afterOf(values)));
    const response = await get(PATH);
    expect(response.status).toBe(422);
    expect(((await response.json()) as { code: string }).code).toBe("too_large");
    expect(rowsAnswer).toHaveBeenCalledTimes(ACTION_LOG_EXPORT_MAX / 1000 + 1);
    await settle();
    expect(appended).toEqual([]);
  });

  it(`gives exactly ${ACTION_LOG_EXPORT_MAX} entries when the next page is empty`, async () => {
    rowsAnswer.mockImplementation((values) =>
      afterOf(values) < ACTION_LOG_EXPORT_MAX ? fullPage(afterOf(values)) : [],
    );
    const response = await get(PATH);
    expect(response.status).toBe(200);
    expect((await response.text()).split("\r\n")).toHaveLength(ACTION_LOG_EXPORT_MAX + 2);
  });

  it("is 503, never a shorter file, when a later page cannot be vouched for", async () => {
    rowsAnswer.mockImplementation((values) =>
      afterOf(values) === 0 ? fullPage(0) : [row(1001, { action: "keystroke" })],
    );
    const response = await get(PATH);
    expect(response.status).toBe(503);
    await settle();
    expect(appended).toEqual([]);
  });
});

describe("exportWindowOf", () => {
  it("keeps the read's bounds: exactly 31 days is allowed, a day more is not", () => {
    const base = "/x?from=2026-12-01T00:00:00Z&format=csv&to=";
    expect(exportWindowOf(`${base}2027-01-01T00:00:00Z`)).not.toBeNull();
    expect(exportWindowOf(`${base}2027-01-01T00:00:01Z`)).toBeNull();
    expect(exportWindowOf(undefined)).toBeNull();
  });
});
