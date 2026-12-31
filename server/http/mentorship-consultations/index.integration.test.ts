import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createMentorshipConsultationRoutesFor } from "./index.ts";

// SRV-MENTOR-1: the HTTP side over a stand-in database. Who may do what is
// decided by the database (pgTAP 232, matrix 030) and checked end to end in
// mentorship-consultations.pg.integration.test.ts.
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "t".repeat(43);
const SLOT = "00000000-0000-4000-8000-00000000a7a1";
const TASK = "00000000-0000-4000-8000-00000000a7c1";
const RECORD = "00000000-0000-4000-8000-00000000a7b1";
const REQUEST_KEY = "6A5B4C3D-2E1F-4A0B-9C8D-7E6F5A4B3C99";
const AT = new Date("2026-12-04T12:00:00.000Z");
const query = vi.fn<(sql: string, values: readonly unknown[]) => unknown[]>();
const withActor: WithActor = (_token, run) =>
  run({
    query: async (sql: string, values?: readonly unknown[]) => {
      const rows = query(sql, values ?? []);
      return { rows, rowCount: rows.length };
    },
  } as ActorTransaction);
/** A database row: the camelCase keys of the test become the snake_case columns. */
const dbRow = (values: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key.replace(/[A-Z]/gu, (c) => `_${c.toLowerCase()}`),
      value,
    ]),
  );
const refusal = (code: string) =>
  Object.assign(new Error("refused"), { code }) as Error & { code: string };
const slotRow = (state: string, extra: Record<string, unknown> = {}) =>
  dbRow({
    id: SLOT,
    startsAt: AT,
    proposedAt: AT,
    state,
    topic: null,
    closedBy: null,
    closedReason: null,
    closedAt: null,
    preparationText: null,
    preparationChangedParagraphs: null,
    preparationResolvedComments: null,
    ...extra,
  });

let server: Running;
beforeAll(async () => {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createMentorshipConsultationRoutesFor({ withActor: withRefs(withRefs(withActor)) }),
  });
});
afterAll(async () => server.close());
beforeEach(() => query.mockReset());

function send(path: string, body?: unknown, token: string | null = TOKEN) {
  const headers = new Headers({ "sec-fetch-site": "same-origin" });
  if (token !== null) headers.set("cookie", `__Host-ductus_session=${token}`);
  if (body === undefined)
    return fetch(`http://127.0.0.1:${server.port}/api/v1/${path}`, { headers });
  headers.set("origin", ORIGIN);
  headers.set("content-type", "application/json");
  return fetch(`http://127.0.0.1:${server.port}/api/v1/${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("opening a mentorship", () => {
  it("passes the student in lowercase, the kind and the topic, and answers the mentorship", async () => {
    query.mockReturnValueOnce([{ id: "00000000-0000-4000-8000-00000000a701" }]);
    const response = await send("mentorships", {
      studentId: "00000000-0000-4000-8000-00000000A703",
      workType: "master_thesis",
      topic: "Izmišljena tema",
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ mentorshipId: "00000000-0000-4000-8000-00000000a701" });
    expect(query.mock.calls[0]?.[1]).toEqual([
      "00000000-0000-4000-8000-00000000a703",
      "master_thesis",
      "Izmišljena tema",
    ]);
  });

  it.each([
    ["ZD403", 404],
    ["ZD409", 409],
    ["ZD422", 422],
    ["ZD503", 503],
  ])("maps %s to %i", async (code, status) => {
    query.mockImplementationOnce(() => {
      throw refusal(code);
    });
    const response = await send("mentorships", {
      studentId: "00000000-0000-4000-8000-00000000a703",
      workType: "master_thesis",
    });
    expect(response.status).toBe(status);
  });

  it("refuses another kind of work before the database", async () => {
    const response = await send("mentorships", {
      studentId: "00000000-0000-4000-8000-00000000a703",
      workType: "essay",
    });
    expect(response.status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("consultation slots", () => {
  it("answers the requested slot with its topic and preparation", async () => {
    query.mockReturnValueOnce([{ id: SLOT }]).mockReturnValueOnce([
      slotRow("requested", {
        topic: "Metoda",
        preparationText: "Izmišljena priprema.",
        preparationChangedParagraphs: 3,
        preparationResolvedComments: 1,
      }),
    ]);
    const response = await send("works/doc-izmisljeni/consultation-slot-requests", {
      startsAt: "2026-12-04T13:00:00+01:00",
      topic: "Metoda",
      preparation: { text: "Izmišljena priprema.", changedParagraphs: 3, resolvedComments: 1 },
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      id: SLOT,
      startsAt: "2026-12-04T12:00:00.000Z",
      proposedAt: "2026-12-04T12:00:00.000Z",
      state: "requested",
      topic: "Metoda",
      closing: null,
      preparation: { text: "Izmišljena priprema.", changedParagraphs: 3, resolvedComments: 1 },
    });
    expect(query.mock.calls[0]?.[1]).toEqual([
      "doc-izmisljeni",
      "2026-12-04T13:00:00+01:00",
      "Metoda",
      "Izmišljena priprema.",
      3,
      1,
    ]);
  });

  it("sends the request key in lowercase to the function that takes it (ARH-S9b)", async () => {
    query.mockReturnValueOnce([{ id: SLOT }]).mockReturnValueOnce([slotRow("requested")]);
    const response = await send("works/doc-izmisljeni/consultation-slot-requests", {
      startsAt: "2026-12-04T12:00:00.000Z",
      requestKey: REQUEST_KEY,
    });
    expect(response.status).toBe(201);
    expect(query.mock.calls[0]?.[0]).toContain("request_consultation_slot_with_key(");
    expect(query.mock.calls[0]?.[1].at(-1)).toBe(REQUEST_KEY.toLowerCase());
  });

  it("answers 422 for the key with other content, and still 409 for a closed slot (ARH-S9b)", async () => {
    query.mockImplementationOnce(() => {
      throw refusal("ZD409");
    });
    const requested = await send("works/doc-izmisljeni/consultation-slot-requests", {
      startsAt: "2026-12-04T12:00:00.000Z",
      requestKey: REQUEST_KEY,
    });
    expect(requested.status).toBe(422);
    expect(await requested.json()).toMatchObject({ code: "invalid_input" });
    query.mockImplementationOnce(() => {
      throw refusal("ZD409");
    });
    const closed = await send(`works/doc-izmisljeni/consultation-slots/${SLOT}/close`, {
      action: "withdraw",
    });
    expect(closed.status).toBe(409);
  });

  it("refuses a preparation without its counts and a text over 4000 code points", async () => {
    for (const preparation of [
      { text: "Samo tekst." },
      { text: "x".repeat(4001), changedParagraphs: 0, resolvedComments: 0 },
    ]) {
      const response = await send("works/doc-izmisljeni/consultation-slot-requests", {
        startsAt: "2026-12-04T12:00:00Z",
        preparation,
      });
      expect(response.status).toBe(422);
    }
    expect(query).not.toHaveBeenCalled();
  });

  it("answers a closed slot with who closed it and why", async () => {
    query
      .mockReturnValueOnce([{ id: SLOT }])
      .mockReturnValueOnce([
        slotRow("declined", { closedBy: "teacher", closedReason: "Zauzeto.", closedAt: AT }),
      ]);
    const response = await send(`works/doc-izmisljeni/consultation-slots/${SLOT}/close`, {
      action: "decline",
      reason: "Zauzeto.",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      state: "declined",
      closing: { by: "teacher", reason: "Zauzeto.", at: "2026-12-04T12:00:00.000Z" },
    });
  });

  it.each([
    ["ZD403", 403],
    ["ZD409", 409],
    ["ZD422", 422],
  ])("maps %s on a closing to %i", async (code, status) => {
    query.mockImplementationOnce(() => {
      throw refusal(code);
    });
    const response = await send(`works/doc-izmisljeni/consultation-slots/${SLOT}/close`, {
      action: "withdraw",
    });
    expect(response.status).toBe(status);
  });

  it("reads a malformed work or slot id as 404 without the database", async () => {
    expect((await send("works/%20x/consultation-slot-details")).status).toBe(404);
    expect(
      (await send("works/doc-izmisljeni/consultation-slots/nije-id/close", { action: "cancel" }))
        .status,
    ).toBe(404);
    expect(query).not.toHaveBeenCalled();
  });

  it("is 401 without a session", async () => {
    expect(
      (await send("works/doc-izmisljeni/consultation-slot-details", undefined, null)).status,
    ).toBe(401);
  });
});

describe("the student's own mark of an agreed task (IDE-R19-SRV)", () => {
  const MARK = `works/doc-izmisljeni/consultation-tasks/${TASK}/student-mark`;
  const LIST = "works/doc-izmisljeni/consultation-task-student-marks";
  const markRow = dbRow({
    taskId: TASK,
    done: true,
    markedAt: new Date("2026-12-05T08:15:00.000Z"),
    givenName: "Dora",
    familyName: "Izmišljena",
  });
  const marked = {
    taskId: TASK,
    done: true,
    markedAt: "2026-12-05T08:15:00.000Z",
    markedBy: { givenName: "Dora", familyName: "Izmišljena" },
  };

  it("answers the mark as the list reads it", async () => {
    query.mockReturnValueOnce([{ id: TASK }]).mockReturnValueOnce([markRow]);
    const response = await send(MARK, { done: true });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(marked);
    expect(query.mock.calls[0]?.[0]).toContain("mark_consultation_task_by_student");
    expect(query.mock.calls[0]?.[1]).toEqual(["doc-izmisljeni", TASK, true]);
  });

  it("lists the marks, none for a work without tasks", async () => {
    query.mockReturnValueOnce([markRow]).mockReturnValueOnce([]);
    expect(await (await send(LIST)).json()).toEqual({ marks: [marked] });
    expect(await (await send(LIST)).json()).toEqual({ marks: [] });
  });

  it.each([
    ["ZD401", 401],
    ["ZD403", 404],
    ["ZD422", 422],
    ["XX000", 503],
  ])("maps %s to %i", async (code, status) => {
    const refuse = () => {
      throw refusal(code);
    };
    query.mockImplementationOnce(refuse).mockImplementationOnce(refuse);
    expect((await send(MARK, { done: true })).status).toBe(status);
    expect((await send(LIST)).status).toBe(status);
  });

  it("refuses before the database what the contract does not take", async () => {
    for (const body of [{}, { done: "da" }, { done: true, by: "netko" }]) {
      expect((await send(MARK, body)).status).toBe(422);
    }
    expect((await send(MARK.replace(TASK, "x"), { done: true })).status).toBe(404);
    expect((await send(MARK, { done: true }, null)).status).toBe(401);
    expect((await send(LIST, undefined, null)).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("agreed tasks", () => {
  const taskRow = (done: boolean) =>
    dbRow({
      id: TASK,
      recordId: RECORD,
      taskPosition: 1,
      body: "Izmišljeni zadatak.",
      done,
      markedAt: done ? new Date("2026-12-05T08:15:00.000Z") : null,
      createdAt: new Date("2026-12-04T12:00:00.000Z"),
    });

  it("answers the marked task as the list reads it", async () => {
    query.mockReturnValueOnce([{ id: TASK }]).mockReturnValueOnce([taskRow(true)]);
    const response = await send(`works/doc-izmisljeni/consultation-tasks/${TASK}/mark`, {
      done: true,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: TASK,
      recordId: RECORD,
      position: 1,
      text: "Izmišljeni zadatak.",
      done: true,
      markedAt: "2026-12-05T08:15:00.000Z",
      createdAt: "2026-12-04T12:00:00.000Z",
      kind: null,
      dueOn: null,
    });
  });

  it("answers the kind and the deadline of a task as the list reads them (SRV-ED-1)", async () => {
    query
      .mockReturnValueOnce([{ id: TASK }])
      .mockReturnValueOnce([
        { ...taskRow(true), ...dbRow({ kind: "student_task", dueOn: "2026-12-20" }) },
      ]);
    const response = await send(`works/doc-izmisljeni/consultation-tasks/${TASK}/mark`, {
      done: true,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ kind: "student_task", dueOn: "2026-12-20" });
  });

  it("adds a task with its kind and deadline and passes them to the function", async () => {
    query
      .mockReturnValueOnce([{ id: TASK }])
      .mockReturnValueOnce([
        { ...taskRow(false), ...dbRow({ kind: "open_question", dueOn: "2026-12-20" }) },
      ]);
    const response = await send(`works/doc-izmisljeni/consultation-records/${RECORD}/tasks`, {
      text: "Izmišljeni zadatak.",
      kind: "open_question",
      dueOn: "2026-12-20",
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ kind: "open_question", dueOn: "2026-12-20" });
    expect(query.mock.calls[0]?.[0]).toContain("add_consultation_task_v2");
    expect(query.mock.calls[0]?.[1]).toEqual([
      "doc-izmisljeni",
      RECORD,
      "Izmišljeni zadatak.",
      "open_question",
      "2026-12-20",
    ]);
  });

  it("adds a plain task with a null kind and deadline", async () => {
    query.mockReturnValueOnce([{ id: TASK }]).mockReturnValueOnce([taskRow(false)]);
    const response = await send(`works/doc-izmisljeni/consultation-records/${RECORD}/tasks`, {
      text: "Izmišljeni zadatak.",
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ kind: null, dueOn: null });
    expect(query.mock.calls[0]?.[1]).toEqual([
      "doc-izmisljeni",
      RECORD,
      "Izmišljeni zadatak.",
      null,
      null,
    ]);
  });

  it("sends the request key of a task in lowercase; with other content it is 422 (ARH-S9b)", async () => {
    const path = `works/doc-izmisljeni/consultation-records/${RECORD}/tasks`;
    const body = { text: "Izmišljeni zadatak.", requestKey: REQUEST_KEY };
    query.mockReturnValueOnce([{ id: TASK }]).mockReturnValueOnce([taskRow(false)]);
    expect((await send(path, body)).status).toBe(201);
    expect(query.mock.calls[0]?.[0]).toContain("add_consultation_task_with_key(");
    expect(query.mock.calls[0]?.[1].at(-1)).toBe(REQUEST_KEY.toLowerCase());
    query.mockImplementationOnce(() => {
      throw refusal("ZD409");
    });
    const other = await send(path, body);
    expect(other.status).toBe(422);
    expect(await other.json()).toMatchObject({ code: "invalid_input" });
  });

  it("refuses a request key that is not a UUID before the database (ARH-S9b)", async () => {
    const requestKey = "nije-uuid";
    const slot = await send("works/doc-izmisljeni/consultation-slot-requests", {
      startsAt: "2026-12-04T12:00:00.000Z",
      requestKey,
    });
    const task = await send(`works/doc-izmisljeni/consultation-records/${RECORD}/tasks`, {
      text: "Izmišljeni zadatak.",
      requestKey,
    });
    expect([slot.status, task.status]).toEqual([422, 422]);
    expect(query).not.toHaveBeenCalled();
  });

  it("is 422 for a day that does not exist or a kind that is not one, before the database", async () => {
    const path = `works/doc-izmisljeni/consultation-records/${RECORD}/tasks`;
    expect((await send(path, { text: "Zadatak.", dueOn: "2026-02-30" })).status).toBe(422);
    expect((await send(path, { text: "Zadatak.", dueOn: "2026-13-01" })).status).toBe(422);
    expect((await send(path, { text: "Zadatak.", dueOn: "20.12.2026." })).status).toBe(422);
    expect((await send(path, { text: "Zadatak.", kind: "nepoznata" })).status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });

  it("is 422 for a deadline the function refuses (before the meeting)", async () => {
    query.mockImplementationOnce(() => {
      throw refusal("ZD422");
    });
    const response = await send(`works/doc-izmisljeni/consultation-records/${RECORD}/tasks`, {
      text: "Zadatak.",
      dueOn: "2026-01-01",
    });
    expect(response.status).toBe(422);
  });

  it("reads a refusal of the database as 404, as the consultation records do", async () => {
    query.mockImplementationOnce(() => {
      throw refusal("ZD403");
    });
    const response = await send(`works/doc-izmisljeni/consultation-records/${RECORD}/tasks`, {
      text: "Studentov zadatak.",
    });
    expect(response.status).toBe(404);
  });

  it("is 503 for an answer outside the contract", async () => {
    query.mockReturnValueOnce([{ ...taskRow(false), ...dbRow({ taskPosition: 21 }) }]);
    expect((await send("works/doc-izmisljeni/consultation-tasks")).status).toBe(503);
  });
});

describe("notices of an opening", () => {
  it("is 422 for a cursor that is not an id and pages by 50", async () => {
    expect((await send("notifications/mentorship-opened?before=nije-id")).status).toBe(422);
    const rows = Array.from({ length: 51 }, (_, i) =>
      dbRow({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        mentorshipId: "00000000-0000-4000-8000-00000000a701",
        workType: "master_thesis",
        topic: null,
        givenName: null,
        familyName: null,
        createdAt: AT,
        readAt: null,
      }),
    );
    // The rows, then the states of all 51 in one call (SRV-OBAV-ARHIVA-MENTOR).
    query.mockReturnValueOnce(rows).mockReturnValueOnce([]);
    const response = await send("notifications/mentorship-opened");
    const body = (await response.json()) as { notifications: unknown[]; nextBefore: string };
    expect(body.notifications).toHaveLength(50);
    expect(body.nextBefore).toBe(rows[49]?.id);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1]?.[1]).toEqual([rows.map((row) => row.id)]);
  });

  // SRV-OBAV-ARHIVA-MENTOR: each notice carries its archive and snooze, always sent.
  const notice = (id: string) =>
    dbRow({
      id,
      mentorshipId: "00000000-0000-4000-8000-00000000a701",
      workType: "master_thesis",
      topic: "Izmišljena tema",
      givenName: "Izmišljena",
      familyName: "Mentorica",
      createdAt: AT,
      readAt: null,
    });
  const N1 = "00000000-0000-4000-8000-00000000a705";
  const N2 = "00000000-0000-4000-8000-00000000a706";

  it("gives archivedAt and snoozedUntil of each notice, null when none", async () => {
    query
      .mockReturnValueOnce([notice(N1), notice(N2)])
      .mockReturnValueOnce([
        { id: N2, archivedAt: AT, snoozedUntil: new Date("2026-12-05T07:00:00.000Z") },
      ]);
    const response = await send("notifications/mentorship-opened");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      notifications: { id: string; archivedAt: unknown; snoozedUntil: unknown }[];
    };
    expect(
      body.notifications.map(({ id, archivedAt, snoozedUntil }) => [id, archivedAt, snoozedUntil]),
    ).toEqual([
      [N1, null, null],
      [N2, AT.toISOString(), "2026-12-05T07:00:00.000Z"],
    ]);
    expect(query.mock.calls[1]?.[0]).toContain("institution.notification_states($1::uuid[])");
  });

  it.each([
    ["a failed state read", new Error("veza")],
    ["a refused state read", refusal("ZD403")],
  ])("is 503 for %s, never an empty inbox or a 404", async (_, error) => {
    query.mockReturnValueOnce([notice(N1)]).mockImplementationOnce(() => {
      throw error;
    });
    const response = await send("notifications/mentorship-opened");
    expect(response.status).toBe(503);
  });

  it("an empty page reads no states", async () => {
    query.mockReturnValueOnce([]);
    const response = await send("notifications/mentorship-opened");
    expect(await response.json()).toEqual({ notifications: [], nextBefore: null });
    expect(query).toHaveBeenCalledTimes(1);
  });
});
