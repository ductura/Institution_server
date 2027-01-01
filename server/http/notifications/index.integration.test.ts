import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createNotificationsRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const COOKIE = `__Host-ductus_session=${"A".repeat(43)}`;
const ID = "00000000-0000-4000-8000-000000001701";
const AT = "2026-11-21T08:00:00.000Z";
const query = vi.fn<ActorTransaction["query"]>();
// POST-SRV-OBAVIJESTI-KANALI: the inbox first reads the caller's reminder days (settings), answered
// here by `days` (no stored value unless a test sets one); every other query goes to `query`.
let days: { key?: string; value: unknown }[] = [];
const settingsRead = vi.fn((sql: string) => sql.includes("settings.read_values"));
const withActor: WithActor = withRefs((_token, run) =>
  run({
    query: ((...args: Parameters<ActorTransaction["query"]>) =>
      settingsRead(String(args[0]))
        ? Promise.resolve({ rows: days, rowCount: days.length })
        : query(...args)) as ActorTransaction["query"],
  }),
);
let running: Running;

beforeEach(async () => {
  query.mockReset();
  days = [];
  // SRV-OBAV-ARHIVA: the lists then read the state of their rows; none is archived or snoozed.
  query.mockResolvedValue({ rows: [], rowCount: 0 });
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createNotificationsRoutesFor({ withActor }, "900"),
  });
});
afterEach(() => running.close());

const url = (suffix = "") => `http://127.0.0.1:${running.port}/api/v1/notifications${suffix}`;
const get = (suffix = "") => fetch(url(suffix), { headers: { cookie: COOKIE } });
const post = (id = ID, headers = { cookie: COOKIE, origin: ORIGIN }, body?: string) =>
  fetch(url(`/${id}/read`), { method: "POST", headers, ...(body === undefined ? {} : { body }) });

it("bounds the inbox page and passes the configured cooldown with the cursor", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    targetId: ID,
    kind: "deadline_reminder",
    createdAt: new Date(AT),
    readAt: null,
  }));
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(`?before=${ID}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    notifications: rows
      .slice(0, 50)
      .map((row) => ({ ...row, createdAt: AT, archivedAt: null, snoozedUntil: null })),
    nextBefore: rows[49]?.id,
  });
  expect(query.mock.calls[0]?.[1]).toEqual([ID, 900, [1, 3]]);
});

it("passes the caller's chosen reminder days to the generator, none when off", async () => {
  for (const [value, expected] of [
    ["off", []],
    ["7", [7]],
    ["1_3_7", [1, 3, 7]],
  ] as const) {
    query.mockClear();
    days = [{ value }];
    expect((await get()).status).toBe(200);
    expect(String(query.mock.calls[0]?.[0])).toContain("list_notifications($1, $2, $3::integer[])");
    expect(query.mock.calls[0]?.[1]).toEqual([null, 900, expected]);
  }
});

it.each(["?before=", "?before=wrong", `?before=${ID}&before=${ID}`, `?before=${ID}&userId=${ID}`])(
  "refuses an invalid inbox query %s without calling the port",
  async (suffix) => {
    expect((await get(suffix)).status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  },
);

it("maps refusal of another account's cursor and unknown notification id to 404", async () => {
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD403" }));
  expect((await get(`?before=${ID}`)).status).toBe(404);
  query.mockResolvedValueOnce({ rows: [{ updated: false }], rowCount: 1 });
  expect((await post()).status).toBe(404);
});

it("marks a notification only with a session and same-origin empty POST", async () => {
  expect((await fetch(url())).status).toBe(401);
  expect((await post(ID, { origin: ORIGIN, cookie: "" })).status).toBe(401);
  expect((await post(ID, { origin: "https://other.example.invalid", cookie: COOKIE })).status).toBe(
    403,
  );
  expect((await post("not-an-id")).status).toBe(404);
  expect((await post(ID, undefined, "payload")).status).toBe(413);
  expect(query).not.toHaveBeenCalled();
  query.mockResolvedValueOnce({ rows: [{ updated: true }], rowCount: 1 });
  expect((await post()).status).toBe(204);
  expect(query.mock.calls[0]?.[1]).toEqual([ID]);
});

// SRV-1607: a new kind is not in the inbox contract; it has a list of its own.
it("leaves the returned-for-revision kind out of the inbox but counts it in the page", async () => {
  const row = (i: number, kind: string) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    targetId: ID,
    kind,
    createdAt: new Date(AT),
    readAt: null,
  });
  const rows = Array.from({ length: 51 }, (_, i) =>
    row(i, i === 1 ? "returned_for_revision" : "deadline_reminder"),
  );
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get();
  expect(response.status).toBe(200);
  const body = (await response.json()) as { notifications: { id: string }[]; nextBefore: string };
  expect(body.notifications).toHaveLength(49);
  expect(body.notifications.map((n) => n.id)).not.toContain(rows[1]?.id);
  expect(body.nextBefore).toBe(rows[49]?.id);
});

// SRV-MENTOR-1: the opening of a mentorship has a list of its own as well.
it("leaves the mentorship-opened kind out of the inbox but counts it in the page", async () => {
  const row = (i: number, kind: string) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    targetId: ID,
    kind,
    createdAt: new Date(AT),
    readAt: null,
  });
  const rows = [row(1, "deadline_reminder"), row(2, "mentorship_opened"), row(3, "comment_posted")];
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get();
  expect(response.status).toBe(200);
  const body = (await response.json()) as { notifications: { id: string }[]; nextBefore: null };
  expect(body.notifications.map((n) => n.id)).toEqual([rows[0]?.id, rows[2]?.id]);
  expect(body.nextBefore).toBeNull();
});

const REVISION_ID = "00000000-0000-4000-8000-000000001711";
const revisionRow = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  targetId: ID,
  documentId: "doc-demo-1",
  comment: "Doradi uvod.",
  revisionDueAt: i % 2 === 0 ? "2026-12-15T12:00:00.000Z" : null,
  createdAt: AT,
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
});

it("lists the notifications of returned work with the work, the comment and the new due date", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => ({
    ...revisionRow(i),
    createdAt: new Date(AT),
    revisionDueAt: i % 2 === 0 ? new Date("2026-12-15T12:00:00.000Z") : null,
  }));
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(`/returned-for-revision?before=${REVISION_ID}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    notifications: Array.from({ length: 50 }, (_, i) => revisionRow(i)),
    nextBefore: rows[49]?.id,
  });
  expect(query.mock.calls[0]?.[1]).toEqual([REVISION_ID]);
});

it("leaves out a returned work whose return the caller cannot read", async () => {
  const row = (i: number) => ({
    ...revisionRow(i),
    createdAt: new Date(AT),
    revisionDueAt: null,
  });
  const unreadable = { ...row(2), documentId: null, comment: null };
  query.mockResolvedValueOnce({ rows: [row(1), unreadable, row(3)], rowCount: 3 });
  const response = await get("/returned-for-revision");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    notifications: [revisionRow(1), revisionRow(3)],
    nextBefore: null,
  });
});

it("answers the returned-for-revision list like the inbox: session, query and cursor", async () => {
  expect((await fetch(url("/returned-for-revision"))).status).toBe(401);
  for (const suffix of ["?before=", "?before=wrong", `?before=${ID}&userId=${ID}`])
    expect((await get(`/returned-for-revision${suffix}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD403" }));
  expect((await get(`/returned-for-revision?before=${ID}`)).status).toBe(404);
  query.mockRejectedValueOnce(new Error("down"));
  expect((await get("/returned-for-revision")).status).toBe(503);
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect(await (await get("/returned-for-revision")).json()).toEqual({
    notifications: [],
    nextBefore: null,
  });
});

// F4-MEN-R10-SRV: a new message and a slot that waits for an answer have a list of their own.
const MESSAGE_ID = "00000000-0000-4000-8000-000000001721";
const messageRow = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  kind: i % 2 === 0 ? "message_posted" : "slot_requested",
  targetId: ID,
  documentId: "doc-demo-1",
  slotId: i % 2 === 0 ? null : ID,
  createdAt: AT,
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
});

it("leaves message and slot kinds out of the inbox but counts them in the page", async () => {
  const row = (i: number, kind: string) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    targetId: ID,
    kind,
    createdAt: new Date(AT),
    readAt: null,
  });
  const rows = [
    row(1, "message_posted"),
    row(2, "slot_requested"),
    row(3, "slot_proposed"),
    row(4, "comment_posted"),
  ];
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const body = (await (await get()).json()) as { notifications: { id: string }[] };
  expect(body.notifications.map((n) => n.id)).toEqual([rows[3]?.id]);
});

it("lists the notifications of messages and slots, a page of 50 with a cursor", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => ({
    ...messageRow(i),
    createdAt: new Date(AT),
  }));
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(`/messages-and-slots?before=${MESSAGE_ID}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    notifications: Array.from({ length: 50 }, (_, i) => messageRow(i)),
    nextBefore: rows[49]?.id,
  });
  expect(query.mock.calls[0]?.[1]).toEqual([MESSAGE_ID]);
});

it("answers the messages-and-slots list like the inbox: session, query, cursor and outage", async () => {
  expect((await fetch(url("/messages-and-slots"))).status).toBe(401);
  for (const suffix of ["?before=", "?before=wrong", `?before=${ID}&userId=${ID}`])
    expect((await get(`/messages-and-slots${suffix}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD403" }));
  expect((await get(`/messages-and-slots?before=${ID}`)).status).toBe(404);
  query.mockRejectedValueOnce(new Error("down"));
  expect((await get("/messages-and-slots")).status).toBe(503);
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect(await (await get("/messages-and-slots")).json()).toEqual({
    notifications: [],
    nextBefore: null,
  });
});

it("never lets a row outside its contract out (a kind of another list)", async () => {
  query.mockResolvedValueOnce({
    rows: [{ ...messageRow(1), kind: "comment_posted", createdAt: new Date(AT) }],
    rowCount: 1,
  });
  expect((await get("/messages-and-slots")).status).toBe(503);
});

// SRV-DS-OBAVIJESTI: a questionnaire of the course that opened has a list of its own.
const questionnaireRow = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  kind: "questionnaire_opened",
  targetId: ID,
  courseId: ID,
  createdAt: AT,
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
});

it("leaves the questionnaire kind out of the inbox but counts it in the page", async () => {
  const row = (i: number, kind: string) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    targetId: ID,
    kind,
    createdAt: new Date(AT),
    readAt: null,
  });
  const rows = [row(1, "questionnaire_opened"), row(2, "comment_posted")];
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const body = (await (await get()).json()) as { notifications: { id: string }[] };
  expect(body.notifications.map((n) => n.id)).toEqual([rows[1]?.id]);
});

it("lists the questionnaire notifications, a page of 50 with a cursor", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => ({
    ...questionnaireRow(i),
    createdAt: new Date(AT),
  }));
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(`/questionnaires?before=${MESSAGE_ID}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    notifications: Array.from({ length: 50 }, (_, i) => questionnaireRow(i)),
    nextBefore: rows[49]?.id,
  });
  expect(query.mock.calls[0]?.[1]).toEqual([MESSAGE_ID]);
});

it("answers the questionnaires list like the inbox: session, query, cursor and outage", async () => {
  expect((await fetch(url("/questionnaires"))).status).toBe(401);
  for (const suffix of ["?before=", "?before=wrong", `?before=${ID}&userId=${ID}`])
    expect((await get(`/questionnaires${suffix}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD403" }));
  expect((await get(`/questionnaires?before=${ID}`)).status).toBe(404);
  query.mockRejectedValueOnce(new Error("down"));
  expect((await get("/questionnaires")).status).toBe(503);
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect(await (await get("/questionnaires")).json()).toEqual({
    notifications: [],
    nextBefore: null,
  });
});

it("never lets a questionnaire row outside its contract out (a kind of another list)", async () => {
  query.mockResolvedValueOnce({
    rows: [{ ...questionnaireRow(1), kind: "comment_posted", createdAt: new Date(AT) }],
    rowCount: 1,
  });
  expect((await get("/questionnaires")).status).toBe(503);
});

// NF-N-OBAV-SRV: a submission, a revision sent for review and a mentorship request, for the
// teacher told. Invented identifiers only.
const STUDENT = "00000000-0000-4000-8000-000000001799";
const KINDS = ["submission_received", "revision_sent", "mentorship_requested"] as const;
const workEventRow = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  kind: KINDS[i % 3]!,
  targetId: ID,
  studentId: STUDENT,
  createdAt: AT,
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
});

it("leaves the three work-event kinds out of the inbox but counts them in the page", async () => {
  const row = (i: number, kind: string) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    targetId: ID,
    kind,
    createdAt: new Date(AT),
    readAt: null,
  });
  const rows = [...KINDS.map((kind, i) => row(i + 1, kind)), row(9, "comment_posted")];
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get();
  expect(response.status).toBe(200);
  const body = (await response.json()) as { notifications: { id: string }[] };
  expect(body.notifications.map((n) => n.id)).toEqual([rows[3]?.id]);
});

it("lists the work-event notifications, a page of 50 with a cursor", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => {
    const { archivedAt, snoozedUntil, ...row } = workEventRow(i);
    expect([archivedAt, snoozedUntil]).toEqual([null, null]);
    return { ...row, createdAt: new Date(AT) };
  });
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(`/work-events?before=${ID}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    notifications: Array.from({ length: 50 }, (_, i) => workEventRow(i)),
    nextBefore: rows[49]?.id,
  });
  expect(String(query.mock.calls[0]?.[0])).toContain(
    "institution.list_work_event_notifications($1)",
  );
  expect(query.mock.calls[0]?.[1]).toEqual([ID]);
});

it("answers the work-events list like the inbox: session, query, cursor and outage", async () => {
  expect((await fetch(url("/work-events"))).status).toBe(401);
  for (const suffix of ["?before=", "?before=wrong", `?before=${ID}&userId=${ID}`])
    expect((await get(`/work-events${suffix}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD403" }));
  expect((await get(`/work-events?before=${ID}`)).status).toBe(404);
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD401" }));
  expect((await get("/work-events")).status).toBe(401);
  query.mockRejectedValueOnce(new Error("down"));
  expect((await get("/work-events")).status).toBe(503);
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect(await (await get("/work-events")).json()).toEqual({ notifications: [], nextBefore: null });
});

it("never lets a work-event row outside its contract out (another kind, no student)", async () => {
  const { archivedAt, snoozedUntil, ...row } = workEventRow(1);
  expect([archivedAt, snoozedUntil]).toEqual([null, null]);
  query.mockResolvedValueOnce({
    rows: [{ ...row, kind: "comment_posted", createdAt: new Date(AT) }],
    rowCount: 1,
  });
  expect((await get("/work-events")).status).toBe(503);
  query.mockResolvedValueOnce({
    rows: [{ ...row, studentId: null, createdAt: new Date(AT) }],
    rowCount: 1,
  });
  expect((await get("/work-events")).status).toBe(503);
});

// NF-N-OBJAVA-SRV: a teacher's announcement tells the student; identifiers only, a list of its own.
const COURSE = "00000000-0000-4000-8000-0000000c0001";
const announcementRow = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  kind: "course_announcement",
  targetId: ID,
  courseId: COURSE,
  createdAt: AT,
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
});

it("leaves the course-announcement kind out of the inbox but counts it in the page", async () => {
  const row = (i: number, kind: string) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    targetId: ID,
    kind,
    createdAt: new Date(AT),
    readAt: null,
  });
  const rows = [
    row(1, "course_announcement"),
    row(2, "comment_posted"),
    row(3, "course_announcement"),
  ];
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get();
  expect(response.status).toBe(200);
  const body = (await response.json()) as { notifications: { id: string }[]; nextBefore: null };
  expect(body.notifications.map((n) => n.id)).toEqual([rows[1]?.id]);
  expect(body.nextBefore).toBeNull();
  // The page of 50 is counted over every kind: an announcement on the 51st place is only the cursor.
  const many = Array.from({ length: 51 }, (_, i) =>
    row(i + 1, i === 49 ? "course_announcement" : "deadline_reminder"),
  );
  query.mockResolvedValueOnce({ rows: many, rowCount: many.length });
  const paged = (await (await get()).json()) as {
    notifications: { id: string }[];
    nextBefore: string;
  };
  expect(paged.notifications).toHaveLength(49);
  expect(paged.nextBefore).toBe(many[49]?.id);
});

it("lists the course-announcement notifications, a page of 50 with a cursor", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => {
    const { archivedAt, snoozedUntil, ...row } = announcementRow(i);
    expect([archivedAt, snoozedUntil]).toEqual([null, null]);
    return { ...row, createdAt: new Date(AT) };
  });
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(`/course-announcements?before=${ID}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    notifications: Array.from({ length: 50 }, (_, i) => announcementRow(i)),
    nextBefore: rows[49]?.id,
  });
  expect(String(query.mock.calls[0]?.[0])).toContain(
    "institution.list_course_announcement_notifications($1)",
  );
  expect(query.mock.calls[0]?.[1]).toEqual([ID]);
});

it("answers the course-announcements list like the inbox: session, query, cursor and outage", async () => {
  expect((await fetch(url("/course-announcements"))).status).toBe(401);
  for (const suffix of ["?before=", "?before=wrong", `?before=${ID}&userId=${ID}`])
    expect((await get(`/course-announcements${suffix}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD403" }));
  expect((await get(`/course-announcements?before=${ID}`)).status).toBe(404);
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD401" }));
  expect((await get("/course-announcements")).status).toBe(401);
  query.mockRejectedValueOnce(new Error("down"));
  expect((await get("/course-announcements")).status).toBe(503);
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect(await (await get("/course-announcements")).json()).toEqual({
    notifications: [],
    nextBefore: null,
  });
});

it("never lets a row outside its contract out of the course-announcements list", async () => {
  const { archivedAt, snoozedUntil, ...row } = announcementRow(1);
  expect([archivedAt, snoozedUntil]).toEqual([null, null]);
  query.mockResolvedValueOnce({
    rows: [{ ...row, kind: "comment_posted", createdAt: new Date(AT) }],
    rowCount: 1,
  });
  expect((await get("/course-announcements")).status).toBe(503);
  query.mockResolvedValueOnce({
    rows: [{ ...row, courseId: null, createdAt: new Date(AT) }],
    rowCount: 1,
  });
  expect((await get("/course-announcements")).status).toBe(503);
});

// NF-N-PRIGOVOR-SRV: an objection to a published assessment tells the teacher of the work, its
// answer tells the student; identifiers only, a list of its own.
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const objectionRow = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  kind: "assessment_objection",
  objectionId: ID,
  assignmentId: ASSIGNMENT,
  documentId: "izmisljeni-rad",
  event: i % 2 === 0 ? "filed" : "answered",
  createdAt: AT,
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
});

it("leaves the assessment-objection kind out of the inbox but counts it in the page", async () => {
  const row = (i: number, kind: string) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    targetId: ID,
    kind,
    createdAt: new Date(AT),
    readAt: null,
  });
  const rows = [row(1, "assessment_objection"), row(2, "comment_posted")];
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const body = (await (await get()).json()) as { notifications: { id: string }[] };
  expect(body.notifications.map((n) => n.id)).toEqual([rows[1]?.id]);
});

it("lists the assessment-objection notifications, a page of 50 with a cursor", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => {
    const { archivedAt, snoozedUntil, ...row } = objectionRow(i);
    expect([archivedAt, snoozedUntil]).toEqual([null, null]);
    return { ...row, createdAt: new Date(AT) };
  });
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(`/assessment-objections?before=${ID}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    notifications: Array.from({ length: 50 }, (_, i) => objectionRow(i)),
    nextBefore: rows[49]?.id,
  });
  expect(String(query.mock.calls[0]?.[0])).toContain(
    "institution.list_assessment_objection_notifications($1)",
  );
  expect(query.mock.calls[0]?.[1]).toEqual([ID]);
});

it("answers the assessment-objections list like the inbox: session, query, cursor and outage", async () => {
  expect((await fetch(url("/assessment-objections"))).status).toBe(401);
  for (const suffix of ["?before=", "?before=wrong", `?before=${ID}&userId=${ID}`])
    expect((await get(`/assessment-objections${suffix}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD403" }));
  expect((await get(`/assessment-objections?before=${ID}`)).status).toBe(404);
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD401" }));
  expect((await get("/assessment-objections")).status).toBe(401);
  query.mockRejectedValueOnce(new Error("down"));
  expect((await get("/assessment-objections")).status).toBe(503);
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect(await (await get("/assessment-objections")).json()).toEqual({
    notifications: [],
    nextBefore: null,
  });
});

it("never lets a row outside its contract out of the assessment-objections list", async () => {
  const { archivedAt, snoozedUntil, ...row } = objectionRow(1);
  expect([archivedAt, snoozedUntil]).toEqual([null, null]);
  for (const bad of [{ kind: "comment_posted" }, { event: "corrected" }, { documentId: " rad" }]) {
    query.mockResolvedValueOnce({
      rows: [{ ...row, ...bad, createdAt: new Date(AT) }],
      rowCount: 1,
    });
    expect((await get("/assessment-objections")).status).toBe(503);
  }
});

// NF-S-ROK-BRISANJA-SRV: an own work will be deleted under its retention period within 30 days;
// the work and its date only, a list of its own.
const DELETES_AT = "2026-12-20T08:00:00.000Z";
const warningRow = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  kind: "retention_warning",
  targetId: ASSIGNMENT,
  documentId: "izmisljeni-rad",
  deletesAt: DELETES_AT,
  createdAt: AT,
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
});
const warningDbRow = (i: number) => {
  const { archivedAt, snoozedUntil, ...row } = warningRow(i);
  expect([archivedAt, snoozedUntil]).toEqual([null, null]);
  return { ...row, deletesAt: new Date(DELETES_AT), createdAt: new Date(AT) };
};

it("leaves the retention-warning kind out of the inbox but counts it in the page", async () => {
  const row = (i: number, kind: string) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    targetId: ID,
    kind,
    createdAt: new Date(AT),
    readAt: null,
  });
  const rows = [row(1, "retention_warning"), row(2, "comment_posted")];
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const body = (await (await get()).json()) as { notifications: { id: string }[] };
  expect(body.notifications.map((n) => n.id)).toEqual([rows[1]?.id]);
});

it("lists the retention-warning notifications, a page of 50 with a cursor", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => warningDbRow(i));
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(`/retention-warnings?before=${ID}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    notifications: Array.from({ length: 50 }, (_, i) => warningRow(i)),
    nextBefore: rows[49]?.id,
  });
  expect(String(query.mock.calls[0]?.[0])).toContain(
    "institution.list_retention_warning_notifications($1)",
  );
  expect(query.mock.calls[0]?.[1]).toEqual([ID]);
});

it("answers the retention-warnings list like the inbox: session, query, cursor and outage", async () => {
  expect((await fetch(url("/retention-warnings"))).status).toBe(401);
  for (const suffix of ["?before=", "?before=wrong", `?before=${ID}&userId=${ID}`])
    expect((await get(`/retention-warnings${suffix}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD403" }));
  expect((await get(`/retention-warnings?before=${ID}`)).status).toBe(404);
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD401" }));
  expect((await get("/retention-warnings")).status).toBe(401);
  query.mockRejectedValueOnce(new Error("down"));
  expect((await get("/retention-warnings")).status).toBe(503);
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect(await (await get("/retention-warnings")).json()).toEqual({
    notifications: [],
    nextBefore: null,
  });
});

it("never lets a row outside its contract out of the retention-warnings list", async () => {
  for (const bad of [{ kind: "comment_posted" }, { documentId: " rad" }, { targetId: "x" }]) {
    query.mockResolvedValueOnce({ rows: [{ ...warningDbRow(1), ...bad }], rowCount: 1 });
    expect((await get("/retention-warnings")).status).toBe(503);
  }
});

// POST-SRV-SAZETAK: the caller's digests, numbers per group only, a list of their own.
const PERIOD_START = "2026-11-21T07:00:00.000Z";
const UNREAD = {
  rokovi: 1,
  komentari: 2,
  predaje: 0,
  poruke: 0,
  mentorstvo: 0,
  ustanova: 3,
  sustav: 0,
};
const digestRow = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  kind: "notification_digest",
  frequency: "daily",
  periodStart: PERIOD_START,
  unread: UNREAD,
  createdAt: AT,
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
});
const digestDbRow = (i: number) => {
  const { archivedAt, snoozedUntil, unread, ...row } = digestRow(i);
  expect([archivedAt, snoozedUntil]).toEqual([null, null]);
  return { ...row, ...unread, periodStart: new Date(PERIOD_START), createdAt: new Date(AT) };
};

it("leaves the digest kind out of the inbox but counts it in the page", async () => {
  const row = (i: number, kind: string) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    targetId: ID,
    kind,
    createdAt: new Date(AT),
    readAt: null,
  });
  const rows = [row(1, "notification_digest"), row(2, "comment_posted")];
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const body = (await (await get()).json()) as { notifications: { id: string }[] };
  expect(body.notifications.map((n) => n.id)).toEqual([rows[1]?.id]);
});

it("lists the digests, a page of 50 with a cursor, with the caller's own schedule", async () => {
  days = [
    { key: "notifications.digest", value: "weekly" },
    { key: "notifications.digest_hour", value: 6 },
    { key: "locale.time_zone", value: "UTC" },
    { key: "locale.week_start", value: "sunday" },
  ];
  const rows = Array.from({ length: 51 }, (_, i) => digestDbRow(i));
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(`/digest?before=${ID}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    notifications: Array.from({ length: 50 }, (_, i) => digestRow(i)),
    nextBefore: rows[49]?.id,
  });
  expect(String(query.mock.calls[0]?.[0])).toContain(
    "institution.list_notification_digests($1, $2, $3, $4, $5)",
  );
  expect(query.mock.calls[0]?.[1]).toEqual([ID, "weekly", 6, "UTC", "sunday"]);
});

it("passes the defaults when the caller stored no schedule: off, 8, Zagreb, Monday", async () => {
  expect((await get("/digest")).status).toBe(200);
  expect(query.mock.calls[0]?.[1]).toEqual([null, "off", 8, "Europe/Zagreb", "monday"]);
});

it("answers the digest list like the inbox: session, query, cursor and outage", async () => {
  expect((await fetch(url("/digest"))).status).toBe(401);
  for (const suffix of ["?before=", "?before=wrong", `?before=${ID}&userId=${ID}`])
    expect((await get(`/digest${suffix}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD403" }));
  expect((await get(`/digest?before=${ID}`)).status).toBe(404);
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD401" }));
  expect((await get("/digest")).status).toBe(401);
  query.mockRejectedValueOnce(new Error("down"));
  expect((await get("/digest")).status).toBe(503);
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect(await (await get("/digest")).json()).toEqual({ notifications: [], nextBefore: null });
});

it("never lets a row outside its contract out of the digest list", async () => {
  for (const bad of [
    { kind: "comment_posted" },
    { frequency: "off" },
    { poruke: -1 },
    { title: "x" },
  ]) {
    query.mockResolvedValueOnce({ rows: [{ ...digestDbRow(1), ...bad }], rowCount: 1 });
    expect((await get("/digest")).status).toBe(503);
  }
});

// NF-S-PRODULJ-OBAV: a request for a longer deadline (to the teachers) and its decision (to the
// student); the request, its kind and state, the proposed time and the student, a list of its own.
const PROPOSED_AT = "2026-12-22T22:59:00.000Z";
const DEADLINE_STUDENT = "00000000-0000-4000-8000-0000000000c1";
const deadlineRow = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  kind: i % 2 === 0 ? "deadline_request_new" : "deadline_request_decided",
  targetId: ASSIGNMENT,
  requestId: `00000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`,
  requestKind: i % 2 === 0 ? "extension" : "late_exception",
  state: i % 2 === 0 ? "pending" : "approved",
  proposedAt: PROPOSED_AT,
  studentId: DEADLINE_STUDENT,
  createdAt: AT,
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
});
const deadlineDbRow = (i: number) => {
  const { archivedAt, snoozedUntil, ...row } = deadlineRow(i);
  expect([archivedAt, snoozedUntil]).toEqual([null, null]);
  return { ...row, proposedAt: new Date(PROPOSED_AT), createdAt: new Date(AT) };
};

it("leaves the deadline-request kinds out of the inbox but counts them in the page", async () => {
  const row = (i: number, kind: string) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    targetId: ID,
    kind,
    createdAt: new Date(AT),
    readAt: null,
  });
  const rows = [
    row(1, "deadline_request_new"),
    row(2, "deadline_request_decided"),
    row(3, "comment_posted"),
  ];
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const body = (await (await get()).json()) as { notifications: { id: string }[] };
  expect(body.notifications.map((n) => n.id)).toEqual([rows[2]?.id]);
});

it("lists the deadline-request notifications, a page of 50 with a cursor", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => deadlineDbRow(i));
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(`/deadline-requests?before=${ID}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    notifications: Array.from({ length: 50 }, (_, i) => deadlineRow(i)),
    nextBefore: rows[49]?.id,
  });
  expect(String(query.mock.calls[0]?.[0])).toContain(
    "institution.list_deadline_request_notifications($1)",
  );
  expect(query.mock.calls[0]?.[1]).toEqual([ID]);
});

it("answers the deadline-requests list like the inbox: session, query, cursor and outage", async () => {
  expect((await fetch(url("/deadline-requests"))).status).toBe(401);
  for (const suffix of ["?before=", "?before=wrong", `?before=${ID}&userId=${ID}`])
    expect((await get(`/deadline-requests${suffix}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD403" }));
  expect((await get(`/deadline-requests?before=${ID}`)).status).toBe(404);
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD401" }));
  expect((await get("/deadline-requests")).status).toBe(401);
  query.mockRejectedValueOnce(new Error("down"));
  expect((await get("/deadline-requests")).status).toBe(503);
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect(await (await get("/deadline-requests")).json()).toEqual({
    notifications: [],
    nextBefore: null,
  });
});

it("never lets a row outside its contract out of the deadline-requests list", async () => {
  for (const bad of [
    { kind: "comment_posted" },
    { state: "rejected" },
    { requestKind: "other" },
    { requestId: "x" },
    { reason: "Bolest." },
  ]) {
    query.mockResolvedValueOnce({ rows: [{ ...deadlineDbRow(0), ...bad }], rowCount: 1 });
    expect((await get("/deadline-requests")).status).toBe(503);
  }
});

// NF-A-OBAVIJEST-SRV: an administrator's announcement to the institution; its own list, with the
// title and the text (the recipient's own).
const announcementOfInstitution = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  kind: "institution_announcement",
  targetId: ID,
  title: "Upisi u ljetni semestar",
  body: "Upisi počinju u ponedjeljak.\nVidimo se.",
  createdAt: AT,
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
});
const announcementOfInstitutionDbRow = (i: number) => {
  const { archivedAt, snoozedUntil, ...row } = announcementOfInstitution(i);
  expect([archivedAt, snoozedUntil]).toEqual([null, null]);
  return { ...row, createdAt: new Date(AT) };
};

it("leaves the institution-announcement kind out of the inbox but counts it in the page", async () => {
  const row = (i: number, kind: string) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    targetId: ID,
    kind,
    createdAt: new Date(AT),
    readAt: null,
  });
  const rows = [row(1, "institution_announcement"), row(2, "comment_posted")];
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const body = (await (await get()).json()) as { notifications: { id: string }[] };
  expect(body.notifications.map((n) => n.id)).toEqual([rows[1]?.id]);
});

it("lists the institution-announcement notifications, a page of 50 with a cursor", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => announcementOfInstitutionDbRow(i));
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(`/institution-announcements?before=${ID}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    notifications: Array.from({ length: 50 }, (_, i) => announcementOfInstitution(i)),
    nextBefore: rows[49]?.id,
  });
  expect(String(query.mock.calls[0]?.[0])).toContain(
    "institution.list_institution_announcement_notifications($1)",
  );
  expect(query.mock.calls[0]?.[1]).toEqual([ID]);
});

it("answers the institution-announcements list like the inbox: session, query, cursor and outage", async () => {
  expect((await fetch(url("/institution-announcements"))).status).toBe(401);
  for (const suffix of ["?before=", "?before=wrong", `?before=${ID}&institutionId=${ID}`])
    expect((await get(`/institution-announcements${suffix}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD403" }));
  expect((await get(`/institution-announcements?before=${ID}`)).status).toBe(404);
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD401" }));
  expect((await get("/institution-announcements")).status).toBe(401);
  query.mockRejectedValueOnce(new Error("down"));
  expect((await get("/institution-announcements")).status).toBe(503);
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  expect(await (await get("/institution-announcements")).json()).toEqual({
    notifications: [],
    nextBefore: null,
  });
});

it("never lets a row outside its contract out of the institution-announcements list", async () => {
  for (const bad of [
    { kind: "comment_posted" },
    { title: "" },
    { body: "t".repeat(4001) },
    { targetId: "x" },
  ]) {
    query.mockResolvedValueOnce({
      rows: [{ ...announcementOfInstitutionDbRow(1), ...bad }],
      rowCount: 1,
    });
    expect((await get("/institution-announcements")).status).toBe(503);
  }
});

// RUBRIKA-STATISTIKA-SRV: a rubric changed after grading, told to the student of a graded work.
const rubricRow = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  kind: "rubric_changed",
  targetId: ASSIGNMENT,
  changeId: `00000000-0000-4000-8000-${String(2000 + i).padStart(12, "0")}`,
  toVersion: 2,
  createdAt: AT,
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
});
const rubricDbRow = (i: number) => {
  const { archivedAt, snoozedUntil, createdAt, ...row } = rubricRow(i);
  expect([archivedAt, snoozedUntil]).toEqual([null, null]);
  return { ...row, createdAt: new Date(createdAt) };
};

it("lists the rubric-change notifications, a page of 50 with a cursor", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => rubricDbRow(i));
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(`/rubric-changes?before=${ID}`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    notifications: Array.from({ length: 50 }, (_, i) => rubricRow(i)),
    nextBefore: rows[49]?.id,
  });
  expect(String(query.mock.calls[0]?.[0])).toContain(
    "institution.list_rubric_change_notifications($1)",
  );
  expect(query.mock.calls[0]?.[1]).toEqual([ID]);
});

it("answers the rubric-changes list like the inbox: session, query, cursor and outage", async () => {
  expect((await fetch(url("/rubric-changes"))).status).toBe(401);
  for (const suffix of ["?before=", "?before=wrong", `?before=${ID}&userId=${ID}`])
    expect((await get(`/rubric-changes${suffix}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD403" }));
  expect((await get(`/rubric-changes?before=${ID}`)).status).toBe(404);
  query.mockRejectedValueOnce(new Error("down"));
  expect((await get("/rubric-changes")).status).toBe(503);
  // A row outside the contract (a criterion leaking in) never goes out.
  query.mockResolvedValueOnce({ rows: [{ ...rubricDbRow(0), criterionId: "a" }], rowCount: 1 });
  expect((await get("/rubric-changes")).status).toBe(503);
});

it("leaves rubric_changed out of the inbox", async () => {
  const row = {
    id: "00000000-0000-4000-8000-000000000001",
    targetId: ID,
    kind: "rubric_changed",
    createdAt: new Date(AT),
    readAt: null,
  };
  query.mockResolvedValueOnce({ rows: [row], rowCount: 1 });
  const body = (await (await get()).json()) as { notifications: unknown[] };
  expect(body.notifications).toEqual([]);
});

// OC-28 and OC-16: a grade published or a published one changed, told to the student of the work.
const gradeRow = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  kind: i % 2 === 0 ? "grade_published" : "grade_changed",
  targetId: ASSIGNMENT,
  documentId: "doc-izmisljeni-ana",
  createdAt: AT,
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
});
const gradeDbRow = (i: number) => {
  const { archivedAt, snoozedUntil, createdAt, ...row } = gradeRow(i);
  expect([archivedAt, snoozedUntil]).toEqual([null, null]);
  return { ...row, createdAt: new Date(createdAt) };
};

it("lists the grade notifications, a page of 50 with a cursor", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => gradeDbRow(i));
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const response = await get(`/grades?before=${ID}`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    notifications: Array.from({ length: 50 }, (_, i) => gradeRow(i)),
    nextBefore: rows[49]?.id,
  });
  expect(String(query.mock.calls[0]?.[0])).toContain("institution.list_grade_notifications($1)");
  expect(query.mock.calls[0]?.[1]).toEqual([ID]);
});

it("answers the grades list like the inbox: session, query, cursor and outage", async () => {
  expect((await fetch(url("/grades"))).status).toBe(401);
  for (const suffix of ["?before=", "?before=wrong", `?before=${ID}&userId=${ID}`])
    expect((await get(`/grades${suffix}`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "ZD403" }));
  expect((await get(`/grades?before=${ID}`)).status).toBe(404);
  query.mockRejectedValueOnce(new Error("down"));
  expect((await get("/grades")).status).toBe(503);
  // A row outside the contract (the grade or the reason leaking in) never goes out.
  for (const leak of [{ grade: "4" }, { reason: "Izmišljen razlog." }]) {
    query.mockResolvedValueOnce({ rows: [{ ...gradeDbRow(0), ...leak }], rowCount: 1 });
    expect((await get("/grades")).status).toBe(503);
  }
});

it("leaves the grade kinds out of the inbox", async () => {
  const rows = ["grade_published", "grade_changed"].map((kind, i) => ({
    id: gradeRow(i).id,
    targetId: ID,
    kind,
    createdAt: new Date(AT),
    readAt: null,
  }));
  query.mockResolvedValueOnce({ rows, rowCount: rows.length });
  const body = (await (await get()).json()) as { notifications: unknown[] };
  expect(body.notifications).toEqual([]);
});
