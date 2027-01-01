import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCommentDelay, createTeacherNotes } from "../../database/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { diffBlocks } from "../../evidence/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import {
  createCommentBankRoutes,
  createCommentDraftRoutes,
  createWorkReviewRoutes,
} from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const ID = "7b6c5d4e-3f2a-4b1c-8d9e-0a1b2c3d4e01";
const ID2 = "7b6c5d4e-3f2a-4b1c-8d9e-0a1b2c3d4e02";
const COURSE = "7b6c5d4e-3f2a-4b1c-8d9e-0a1b2c3d4e0c";
const AT = new Date("2026-11-21T09:00:00.000Z");
const ANCHOR = { nodeId: ID, quote: "odlomak", prefix: "", suffix: "", startHint: 0, endHint: 7 };

const query = vi.fn<ActorTransaction["query"]>();
const compare = vi.fn();
const compareStructured = vi.fn();
const withActor: WithActor = (_token, run) => run({ query: query as ActorTransaction["query"] });
let server: Running;

beforeEach(async () => {
  query.mockReset();
  compare.mockReset();
  compareStructured.mockReset();
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [
      ...createCommentDraftRoutes(createCommentDelay(withRefs(withActor))),
      ...createCommentBankRoutes(createTeacherNotes(withRefs(withActor))),
      ...createWorkReviewRoutes(createCommentDelay(withRefs(withActor)), () => ({
        compare,
        compareStructured,
      })),
    ],
  });
});
afterEach(() => server.close());

const base = () => `http://127.0.0.1:${server.port}/api/v1`;
const cookie = { cookie: `__Host-ductus_session=${TOKEN}` };
const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base()}${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...cookie,
      ...headers,
    },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
const DRAFTS = "/works/izmisljeni-rad/comment-drafts";
const rows = (...r: Record<string, unknown>[]) => ({ rows: r, rowCount: r.length });

// OC-22: the rubric criterion linked to the thread.
const CRITERION = { rubricVersion: 0, criterionId: "sources", title: "workingCriteria.sources" };

it("lists the caller's drafts, the same rows with the window as an ISO instant", async () => {
  query.mockResolvedValueOnce(
    rows({
      threadId: ID,
      commentId: ID,
      position: 1,
      text: "Izmišljena napomena.",
      anchor: ANCHOR,
      state: "open",
      createdWindow: AT,
      kind: "q",
      criterion: CRITERION,
    }),
  );
  const response = await fetch(`${base()}${DRAFTS}`, { headers: cookie });
  expect(response.status).toBe(200);
  const { drafts } = (await response.json()) as {
    drafts: { createdWindow: string; kind: string | null; criterion: unknown }[];
  };
  expect(drafts).toHaveLength(1);
  expect(drafts[0]!.kind).toBe("q");
  expect(drafts[0]!.criterion).toEqual(CRITERION);
  expect(drafts[0]!.createdWindow).toBe("2026-11-21T09:00:00.000Z");
});

it("opens a draft thread with an anchor and drafts a reply with a thread id", async () => {
  query.mockResolvedValueOnce(rows({ id: ID }));
  const opened = await send("POST", DRAFTS, { text: "Izmišljena napomena.", anchor: ANCHOR });
  expect(opened.status).toBe(201);
  expect(await opened.json()).toEqual({ threadId: ID });
  expect(query.mock.calls[0]![1]).toEqual([
    "izmisljeni-rad",
    "Izmišljena napomena.",
    JSON.stringify(ANCHOR),
  ]);
  query.mockResolvedValueOnce(rows({ id: ID }));
  const reply = await send("POST", DRAFTS, { threadId: ID, text: "Izmišljen odgovor." });
  expect(reply.status).toBe(201);
  expect(await reply.json()).toEqual({ commentId: ID });
});

it.each([
  ["blank", { text: "  ", anchor: ANCHOR }],
  ["no anchor and no thread", { text: "x" }],
  ["both anchor and thread", { text: "x", anchor: ANCHOR, threadId: ID }],
  ["unknown key", { text: "x", anchor: ANCHOR, extra: 1 }],
  ["control character", { text: "a\u0000b", anchor: ANCHOR }],
  ["bidi override", { text: "a‮b", anchor: ANCHOR }],
  ["not normalized", { text: "e\u0301", anchor: ANCHOR }],
  ["thread id that is no id", { text: "x", threadId: "nije-id" }],
])("refuses a %s draft and never reaches the database", async (_name, body) => {
  expect((await send("POST", DRAFTS, body)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

describe("a draft with a kind and a general draft (EDI-R20)", () => {
  const SECOND = `${DRAFTS}/v2`;
  const sql = () => query.mock.calls[0]!;

  it("opens a general draft: a null anchor reaches the database as SQL null, with the kind", async () => {
    query.mockResolvedValueOnce(rows({ id: ID }));
    const answer = await send("POST", SECOND, {
      text: "Opći komentar.",
      anchor: null,
      kind: "praise",
    });
    expect(answer.status).toBe(201);
    expect(await answer.json()).toEqual({ threadId: ID });
    expect(sql()[0]).toContain("create_comment_draft_v2");
    expect(sql()[1]).toEqual(["izmisljeni-rad", "Opći komentar.", null, "praise"]);
  });

  it("opens an anchored draft, and a missing kind is none", async () => {
    query.mockResolvedValueOnce(rows({ id: ID }));
    const answer = await send("POST", SECOND, { text: "Napomena.", anchor: ANCHOR });
    expect(answer.status).toBe(201);
    expect(sql()[1]).toEqual(["izmisljeni-rad", "Napomena.", JSON.stringify(ANCHOR), null]);
  });

  it("refuses a kind outside the bank's, a missing anchor key and extra keys before the database", async () => {
    for (const body of [
      { text: "Napomena.", anchor: null, kind: "other" },
      { text: "Napomena.", kind: "q" },
      { text: "Napomena.", anchor: null, extra: 1 },
      { text: "   ", anchor: null },
    ]) {
      expect((await send("POST", SECOND, body)).status).toBe(422);
    }
    expect(query).not.toHaveBeenCalled();
  });

  it("answers 404 for a work the caller does not teach and 422 when the database says invalid", async () => {
    query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ZD403" }));
    expect((await send("POST", SECOND, { text: "Napomena.", anchor: null })).status).toBe(404);
    query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ZD422" }));
    expect((await send("POST", SECOND, { text: "Napomena.", anchor: null })).status).toBe(422);
  });

  it("answers 401 without a session cookie", async () => {
    const answer = await fetch(`${base()}${SECOND}`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ text: "Napomena.", anchor: null }),
    });
    expect(answer.status).toBe(401);
  });

  it("an unexpected kind in a row of the list is unavailable", async () => {
    query.mockResolvedValueOnce(
      rows({
        threadId: ID,
        commentId: ID,
        position: 1,
        text: "x",
        anchor: null,
        state: "open",
        createdWindow: AT,
        kind: "nesto",
      }),
    );
    expect((await fetch(`${base()}${DRAFTS}`, { headers: cookie })).status).toBe(503);
  });
});

it("publishes the drafts and answers how many, and 409 when there is none", async () => {
  query.mockResolvedValueOnce(rows({ published: 3 }));
  const response = await send("POST", "/works/izmisljeni-rad/comments/publish");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ published: 3 });
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ZD409" }));
  expect((await send("POST", "/works/izmisljeni-rad/comments/publish")).status).toBe(409);
});

describe("publish-selected", () => {
  const PATH = "/works/izmisljeni-rad/comments/publish-selected";
  const ID2 = "7b6c5d4e-3f2a-4b1c-8d9e-0a1b2c3d4e02";
  const draft = (commentId: string) => ({
    threadId: ID,
    commentId,
    position: 1,
    text: "Izmišljena napomena.",
    anchor: ANCHOR,
    state: "open",
    createdWindow: AT,
    kind: null,
    criterion: null,
  });

  // The first query takes the lock of the drafts (one void row), then the list, then the publish.
  it("publishes when the ids are exactly the caller's drafts", async () => {
    query.mockResolvedValueOnce(rows({}));
    query.mockResolvedValueOnce(rows(draft(ID), draft(ID2)));
    query.mockResolvedValueOnce(rows({ published: 2 }));
    const response = await send("POST", PATH, { draftIds: [ID2, ID] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ published: 2 });
  });

  it.each([
    ["a draft was not seen", [ID]],
    ["an id comes twice", [ID, ID, ID2]],
  ])("answers 409 and publishes nothing when %s", async (_, draftIds) => {
    query.mockResolvedValueOnce(rows({}));
    query.mockResolvedValueOnce(rows(draft(ID), draft(ID2)));
    expect((await send("POST", PATH, { draftIds })).status).toBe(409);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["22P02", 404],
    ["22P05", 503],
    ["57P01", 503],
  ])("answers a lock refused with %s by %i", async (code, status) => {
    // 22P02: the work's id in the path is no UUID, so there is no such work.
    query.mockRejectedValueOnce(Object.assign(new Error("x"), { code }));
    expect((await send("POST", PATH, { draftIds: [ID] })).status).toBe(status);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no ids", { draftIds: [] }],
    ["an id that is no id", { draftIds: ["nije-id"] }],
    ["no body key", {}],
    ["an unknown key", { draftIds: [ID], extra: 1 }],
  ])("refuses %s with 422 and never reaches the database", async (_, body) => {
    expect((await send("POST", PATH, body)).status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });

  it("refuses a missing body with 415", async () => {
    expect((await send("POST", PATH)).status).toBe(415);
    expect(query).not.toHaveBeenCalled();
  });
});

it("discards a draft with 204 and answers 404 for one that is not the caller's", async () => {
  query.mockResolvedValueOnce(rows({}));
  expect((await send("DELETE", `/comment-drafts/${ID}`)).status).toBe(204);
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ZD403" }));
  expect((await send("DELETE", `/comment-drafts/${ID}`)).status).toBe(404);
  expect((await send("DELETE", "/comment-drafts/nije-id")).status).toBe(404);
});

it("adds shared entries to the bank only for a client that asks with Prefer", async () => {
  query.mockResolvedValueOnce(
    rows(
      {
        templateId: ID,
        kind: "must",
        body: "Navedite izvor.",
        label: "Izvor",
        category: "citation",
        sharedCourseId: null,
        mine: true,
        createdAt: AT,
      },
      {
        templateId: ID2,
        kind: "q",
        body: "Zašto?",
        label: null,
        category: null,
        sharedCourseId: COURSE,
        mine: false,
        createdAt: AT,
      },
    ),
  );
  const listed = await fetch(`${base()}/teacher/comment-bank`, {
    headers: { ...cookie, prefer: "include-shared-entries" },
  });
  expect(await listed.json()).toEqual({
    entries: [
      {
        id: ID,
        kind: "must",
        text: "Navedite izvor.",
        label: "Izvor",
        category: "citation",
        sharedCourseId: null,
        mine: true,
        createdAt: AT.toISOString(),
      },
      {
        id: ID2,
        kind: "q",
        text: "Zašto?",
        label: null,
        category: null,
        sharedCourseId: COURSE,
        mine: false,
        createdAt: AT.toISOString(),
      },
    ],
  });
  expect(String(query.mock.lastCall?.[0])).toContain("collaboration.list_comment_bank()");
});

it.each([undefined, "return=minimal"])(
  "serves the bank in its first shape without the preference (Prefer: %s)",
  async (prefer) => {
    // The deployed web client refuses unknown fields and shows every entry as the caller's own.
    query.mockResolvedValueOnce(
      rows({
        templateId: ID,
        kind: "must",
        body: "Navedite izvor.",
        label: "Izvor",
        category: "citation",
        createdAt: AT,
      }),
    );
    const listed = await fetch(`${base()}/teacher/comment-bank`, {
      headers: { ...cookie, ...(prefer === undefined ? {} : { prefer }) },
    });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toStrictEqual({
      entries: [
        {
          id: ID,
          kind: "must",
          text: "Navedite izvor.",
          label: "Izvor",
          category: "citation",
          createdAt: AT.toISOString(),
        },
      ],
    });
    expect(String(query.mock.lastCall?.[0])).toContain("collaboration.list_comment_templates()");
  },
);

it("saves, edits and deletes bank entries; the text rules apply", async () => {
  query.mockResolvedValueOnce(rows({ id: ID, createdAt: AT }));
  const saved = await send("POST", "/teacher/comment-bank", {
    text: "Navedite izvor.",
    kind: "must",
  });
  expect(saved.status).toBe(201);
  expect(await saved.json()).toEqual({ id: ID, createdAt: AT.toISOString() });
  expect((await send("POST", "/teacher/comment-bank", { text: "x", kind: "loud" })).status).toBe(
    422,
  );
  expect((await send("POST", "/teacher/comment-bank", { text: "   ", kind: "q" })).status).toBe(
    422,
  );
  query.mockResolvedValueOnce(rows({}));
  expect((await send("DELETE", `/teacher/comment-bank/${ID}`)).status).toBe(204);
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ZD403" }));
  expect((await send("DELETE", `/teacher/comment-bank/${ID}`)).status).toBe(404);
});

it("saves a bank entry with its label, or none", async () => {
  query.mockResolvedValueOnce(rows({ id: ID, createdAt: AT }));
  expect(
    (await send("POST", "/teacher/comment-bank", { text: "Tekst.", kind: "q", label: "Oznaka" }))
      .status,
  ).toBe(201);
  expect(query.mock.calls.at(-1)![1]).toEqual(["Tekst.", "q", "Oznaka", null]);
  query.mockResolvedValueOnce(rows({ id: ID, createdAt: AT }));
  await send("POST", "/teacher/comment-bank", { text: "Tekst.", kind: "q" });
  expect(query.mock.calls.at(-1)![1]).toEqual(["Tekst.", "q", null, null]);
  const before = query.mock.calls.length;
  for (const label of ["", "   ", "x".repeat(41), "a\u0000b", "e\u0301", "a\u202eb", 7]) {
    expect(
      (await send("POST", "/teacher/comment-bank", { text: "Tekst.", kind: "q", label })).status,
    ).toBe(422);
  }
  expect(query.mock.calls.length).toBe(before);
});

it("replaces a bank entry: the body goes to the database, the answer is 204, another's is 404", async () => {
  query.mockResolvedValueOnce(rows({}));
  const put = await send("PUT", `/teacher/comment-bank/${ID}`, {
    text: "Novi tekst.",
    kind: "sugg",
    label: "Nova",
  });
  expect(put.status).toBe(204);
  expect(query.mock.calls.at(-1)![1]).toEqual([ID, "Novi tekst.", "sugg", "Nova", null]);
  query.mockResolvedValueOnce(rows({}));
  expect((await send("PUT", `/teacher/comment-bank/${ID}`, { text: "T.", kind: "q" })).status).toBe(
    204,
  );
  expect(query.mock.calls.at(-1)![1]).toEqual([ID, "T.", "q", null, null]);
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ZD403" }));
  expect((await send("PUT", `/teacher/comment-bank/${ID}`, { text: "T.", kind: "q" })).status).toBe(
    404,
  );
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "XX000" }));
  expect((await send("PUT", `/teacher/comment-bank/${ID}`, { text: "T.", kind: "q" })).status).toBe(
    503,
  );
  const before = query.mock.calls.length;
  expect(
    (await send("PUT", "/teacher/comment-bank/nije-id", { text: "T.", kind: "q" })).status,
  ).toBe(404);
  expect((await send("PUT", `/teacher/comment-bank/${ID}`, { text: " ", kind: "q" })).status).toBe(
    422,
  );
  expect(
    (await send("PUT", `/teacher/comment-bank/${ID}`, { text: "T.", kind: "loud" })).status,
  ).toBe(422);
  expect(
    (await send("PUT", `/teacher/comment-bank/${ID}`, { text: "T.", kind: "q", label: "" })).status,
  ).toBe(422);
  expect(query.mock.calls.length).toBe(before);
});

it("shares a bank entry with a course, ends the sharing on null, and leaves it alone when omitted", async () => {
  const entry = { text: "T.", kind: "q" };
  const put = (extra: object) => send("PUT", `/teacher/comment-bank/${ID}`, { ...entry, ...extra });
  query.mockResolvedValueOnce(rows({ id: ID, createdAt: AT }));
  expect(
    (await send("POST", "/teacher/comment-bank", { ...entry, sharedCourseId: COURSE })).status,
  ).toBe(201);
  expect(query.mock.calls.at(-1)![1]).toEqual(["T.", "q", null, null, COURSE]);
  for (const sharedCourseId of [COURSE, null]) {
    query.mockResolvedValueOnce(rows({}));
    expect((await put({ sharedCourseId })).status).toBe(204);
    expect(query.mock.calls.at(-1)![1]).toEqual([ID, "T.", "q", null, null, sharedCourseId]);
  }
  // Without the field the call has no course argument at all, so an older client changes nothing.
  query.mockResolvedValueOnce(rows({}));
  expect((await put({})).status).toBe(204);
  expect(query.mock.calls.at(-1)![1]).toEqual([ID, "T.", "q", null, null]);
  // A course the caller does not teach has a reason of its own, apart from invalid input and a full bank.
  for (const [sqlstate, reason, reasonKey] of [
    ["ZD404", "course_not_taught", "errors.courseNotTaught"],
    ["ZD422", undefined, undefined],
  ]) {
    for (const [method, path] of [
      ["POST", "/teacher/comment-bank"],
      ["PUT", `/teacher/comment-bank/${ID}`],
    ] as const) {
      query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: sqlstate }));
      const answer = await send(method, path, { ...entry, sharedCourseId: COURSE });
      expect(answer.status).toBe(422);
      const problem = (await answer.json()) as Record<string, unknown>;
      expect(problem).toMatchObject({ error: "invalid_input", code: "invalid_input" });
      expect([problem.reason, problem.reasonKey]).toEqual([reason, reasonKey]);
    }
  }
  const before = query.mock.calls.length;
  for (const sharedCourseId of ["nije-id", "", 7]) {
    expect((await put({ sharedCourseId })).status).toBe(422);
    expect((await send("POST", "/teacher/comment-bank", { ...entry, sharedCourseId })).status).toBe(
      422,
    );
  }
  expect(query.mock.calls.length).toBe(before);
});

it("saves and replaces a bank entry with its category (NTE-BAN-1-SRV), or none", async () => {
  for (const category of ["structure", "citation", "language", "content"]) {
    query.mockResolvedValueOnce(rows({ id: ID, createdAt: AT }));
    expect(
      (await send("POST", "/teacher/comment-bank", { text: "Tekst.", kind: "q", category })).status,
    ).toBe(201);
    expect(query.mock.calls.at(-1)![1]).toEqual(["Tekst.", "q", null, category]);
  }
  query.mockResolvedValueOnce(rows({ id: ID, createdAt: AT }));
  await send("POST", "/teacher/comment-bank", { text: "Tekst.", kind: "q", category: null });
  expect(query.mock.calls.at(-1)![1]).toEqual(["Tekst.", "q", null, null]);
  query.mockResolvedValueOnce(rows({}));
  expect(
    (
      await send("PUT", `/teacher/comment-bank/${ID}`, {
        text: "T.",
        kind: "q",
        label: "Oznaka",
        category: "language",
      })
    ).status,
  ).toBe(204);
  expect(query.mock.calls.at(-1)![1]).toEqual([ID, "T.", "q", "Oznaka", "language"]);
  const before = query.mock.calls.length;
  for (const category of ["grammar", "Citation", "", 3, ["content"]]) {
    expect(
      (await send("POST", "/teacher/comment-bank", { text: "Tekst.", kind: "q", category })).status,
    ).toBe(422);
    expect(
      (await send("PUT", `/teacher/comment-bank/${ID}`, { text: "T.", kind: "q", category }))
        .status,
    ).toBe(422);
  }
  expect(query.mock.calls.length).toBe(before);
});

it("answers 503 for a stored category outside the four, never a value the contract does not allow", async () => {
  query.mockResolvedValueOnce(
    rows({ templateId: ID, kind: "q", body: "x", label: null, category: "grammar", createdAt: AT }),
  );
  expect((await fetch(`${base()}/teacher/comment-bank`, { headers: cookie })).status).toBe(503);
});

it("marks a work reviewed with the revision the database gives, never one from the body", async () => {
  query.mockResolvedValueOnce(rows({ reviewedRevision: "4", reviewedAt: AT }));
  const response = await send("POST", "/works/izmisljeni-rad/review");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ reviewedRevision: 4, reviewedAt: AT.toISOString() });
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ZD409" }));
  expect((await send("POST", "/works/izmisljeni-rad/review")).status).toBe(409);
});

it("ignores a body on the review without one: the current revision is marked, as before", async () => {
  for (const body of ["", {}, { reviewedRevision: 2 }, "{"]) {
    query.mockResolvedValueOnce(rows({ reviewedRevision: "4", reviewedAt: AT }));
    expect((await send("POST", "/works/izmisljeni-rad/review", body)).status).toBe(200);
    expect(query.mock.calls.at(-1)![0]).toContain("collaboration.mark_work_reviewed($1)");
    expect(query.mock.calls.at(-1)![1]).toEqual(["izmisljeni-rad"]);
  }
});

it("marks the revision the teacher has seen and answers the mark that stands", async () => {
  const review = "/works/izmisljeni-rad/review/v2";
  query.mockResolvedValueOnce(rows({ reviewedRevision: "4", reviewedAt: AT }));
  const seen = await send("POST", review, { reviewedRevision: 2 });
  expect(seen.status).toBe(200);
  // The mark that stands may be newer than the seen revision.
  expect(await seen.json()).toEqual({ reviewedRevision: 4, reviewedAt: AT.toISOString() });
  expect(query.mock.calls.at(-1)![0]).toContain("collaboration.mark_work_reviewed_v2(");
  expect(query.mock.calls.at(-1)![1]).toEqual(["izmisljeni-rad", 2]);
  for (const [code, status] of [
    ["ZD409", 409],
    ["ZD403", 404],
  ] as const) {
    query.mockRejectedValueOnce(Object.assign(new Error("x"), { code }));
    expect((await send("POST", review, { reviewedRevision: 99 })).status, code).toBe(status);
  }
});

it("refuses a body that names no usable seen revision, before the mark is written", async () => {
  const review = "/works/izmisljeni-rad/review/v2";
  const before = query.mock.calls.length;
  for (const body of [
    {},
    { reviewedRevision: 0 },
    { reviewedRevision: -1 },
    { reviewedRevision: 1.5 },
    { reviewedRevision: "2" },
    { reviewedRevision: null },
    { reviewedRevision: 2, other: true },
    [],
  ])
    expect((await send("POST", review, body)).status, JSON.stringify(body)).toBe(422);
  expect((await send("POST", review, "{")).status).toBe(400);
  // Bytes and not a string: fetch adds a type of its own to a string.
  for (const type of [{ "content-type": "text/plain" }, {}]) {
    const response = await fetch(`${base()}${review}`, {
      method: "POST",
      headers: { origin: ORIGIN, ...cookie, ...type },
      body: new TextEncoder().encode('{"reviewedRevision":2}'),
    });
    expect(response.status).toBe(415);
  }
  expect(query.mock.calls.length).toBe(before);
});

const WORK = rows({
  assignmentId: "7b6c5d4e-3f2a-4b1c-8d9e-0a1b2c3d4e0a",
  studentId: "7b6c5d4e-3f2a-4b1c-8d9e-0a1b2c3d4e0b",
});
/** The reads of the review state: the mark, the work, the submissions, the mark again. */
const reviewRows = (reviewed: number | null, current: number, submitted: readonly number[]) => {
  const mark = rows({
    reviewedRevision: reviewed === null ? null : String(reviewed),
    reviewedAt: reviewed === null ? null : AT,
    currentRevision: String(current),
  });
  query.mockResolvedValueOnce(mark);
  query.mockResolvedValueOnce(WORK);
  query.mockResolvedValueOnce(
    rows(...submitted.map((revision) => ({ kind: "submission", revision: String(revision) }))),
  );
  query.mockResolvedValueOnce(mark);
};
const changes = () =>
  fetch(`${base()}/works/izmisljeni-rad/changes-since-review`, { headers: cookie });

it("answers the changes without asking for a comparison before a review or when nothing changed", async () => {
  query.mockResolvedValueOnce(
    rows({ reviewedRevision: null, reviewedAt: null, currentRevision: "4" }),
  );
  query.mockResolvedValueOnce(rows());
  expect(await (await changes()).json()).toEqual({
    reviewedRevision: null,
    reviewedAt: null,
    currentRevision: 4,
    fromRevision: null,
    toRevision: null,
    changed: false,
    blocks: [],
    moves: [],
  });
  reviewRows(null, 4, [4]);
  expect(await (await changes()).json()).toMatchObject({ fromRevision: null, toRevision: 4 });
  reviewRows(4, 4, [4]);
  expect(await (await changes()).json()).toEqual({
    reviewedRevision: 4,
    reviewedAt: AT.toISOString(),
    currentRevision: 4,
    fromRevision: 4,
    toRevision: 4,
    changed: false,
    blocks: [],
    moves: [],
  });
  // Reviewed before anything was submitted: no submission is the baseline.
  reviewRows(1, 4, [3]);
  expect(await (await changes()).json()).toMatchObject({ fromRevision: null, changed: false });
  expect(compare).not.toHaveBeenCalled();
});

it("shows nothing the student wrote after the submission when no new submission came", async () => {
  // Submitted at 5, the teacher reviewed it, the student wrote on to revision 9.
  reviewRows(5, 9, [5]);
  expect(await (await changes()).json()).toEqual({
    reviewedRevision: 5,
    reviewedAt: AT.toISOString(),
    currentRevision: 9,
    fromRevision: 5,
    toRevision: 5,
    changed: false,
    blocks: [],
    moves: [],
  });
  expect(compare).not.toHaveBeenCalled();
});

it("compares the last reviewed submission with the last submission, never the current revision", async () => {
  const blocks = [
    { kind: "paragraph", text: "Stari.", change: "removed" },
    { kind: "paragraph", text: "Novi.", change: "added" },
  ];
  // Rounds at 2 and 5; reviewed at 3 (after the first submission); the live text is at 9.
  reviewRows(3, 9, [2, 5]);
  const moves = [
    {
      nodeId: "izmisljeni-blok",
      state: "moved",
      from: { position: 2, heading: "Uvod" },
      to: { position: 3, heading: "Metoda" },
    },
  ];
  compare.mockResolvedValueOnce({ status: "ok", from: 2, to: 5, blocks, moves });
  expect(await (await changes()).json()).toEqual({
    reviewedRevision: 3,
    reviewedAt: AT.toISOString(),
    currentRevision: 9,
    fromRevision: 2,
    toRevision: 5,
    changed: true,
    blocks,
    moves,
  });
  expect(compare).toHaveBeenCalledWith("izmisljeni-rad", 2, 5);
  expect(compare).not.toHaveBeenCalledWith("izmisljeni-rad", expect.anything(), 9);
  reviewRows(2, 4, [2, 4]);
  compare.mockResolvedValueOnce({
    status: "ok",
    from: 2,
    to: 4,
    blocks: [{ kind: "paragraph", text: "Isti.", change: "unchanged" }],
    moves: [],
  });
  expect(((await (await changes()).json()) as { changed: boolean }).changed).toBe(false);
});

it("reports the preceding section on both sides of a moved heading", async () => {
  const intro = { kind: "heading", level: 1, text: "Uvod" } as const;
  const method = { kind: "heading", level: 1, text: "Metoda" } as const;
  const heading = { kind: "heading", level: 2, text: "Mjerenja" } as const;
  const introText = { kind: "paragraph", text: "Pitanje." } as const;
  const methodText = { kind: "paragraph", text: "Postupak." } as const;
  const before = [intro, heading, introText, method, methodText];
  const after = [intro, introText, method, heading, methodText];
  const blocks = diffBlocks(before, after);
  const moves = [
    {
      nodeId: ID,
      state: "moved",
      from: { position: 1, heading: "Uvod" },
      to: { position: 3, heading: "Metoda" },
    },
  ];
  reviewRows(3, 9, [2, 5]);
  compare.mockResolvedValueOnce({ status: "ok", from: 2, to: 5, blocks, moves });

  const response = await changes();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    fromRevision: 2,
    toRevision: 5,
    changed: true,
    moves: [
      {
        nodeId: ID,
        state: "moved",
        from: { position: 1, heading: "Uvod" },
        to: { position: 3, heading: "Metoda" },
      },
    ],
  });
  expect(compare).toHaveBeenCalledExactlyOnceWith("izmisljeni-rad", 2, 5);
});

it("reports a move when two submitted blocks with identical text swap ids", async () => {
  const submitted = [
    { kind: "paragraph", text: "Isti." },
    { kind: "paragraph", text: "Isti." },
  ] as const;
  const blocks = diffBlocks(submitted, submitted);
  const moves = [
    {
      nodeId: ID,
      state: "moved",
      from: { position: 0, heading: null },
      to: { position: 1, heading: null },
    },
  ];
  reviewRows(3, 9, [2, 5]);
  compare.mockResolvedValueOnce({ status: "ok", from: 2, to: 5, blocks, moves });

  const response = await changes();
  expect(response.status).toBe(200);
  expect(await response.json()).toStrictEqual({
    reviewedRevision: 3,
    reviewedAt: AT.toISOString(),
    currentRevision: 9,
    fromRevision: 2,
    toRevision: 5,
    changed: true,
    blocks: [
      { kind: "paragraph", text: "Isti.", change: "unchanged" },
      { kind: "paragraph", text: "Isti.", change: "unchanged" },
    ],
    moves: [
      {
        nodeId: ID,
        state: "moved",
        from: { position: 0, heading: null },
        to: { position: 1, heading: null },
      },
    ],
  });
  expect(compare).toHaveBeenCalledExactlyOnceWith("izmisljeni-rad", 2, 5);
});

const structuredChanges = (headers: Record<string, string> = cookie) =>
  fetch(base() + "/works/izmisljeni-rad/changes-since-review/structured", { headers });

it("returns no structured diff without a pair of submitted revisions", async () => {
  reviewRows(5, 9, [5]);
  const response = await structuredChanges();
  expect(response.status).toBe(200);
  expect(await response.json()).toStrictEqual({
    reviewedRevision: 5,
    reviewedAt: AT.toISOString(),
    currentRevision: 9,
    fromRevision: 5,
    toRevision: 5,
    changed: false,
    blocks: [],
    moves: [],
  });
  expect(compareStructured).not.toHaveBeenCalled();
  expect(compare).not.toHaveBeenCalled();
});

it("applies the same session and work authorization to the structured route before replay", async () => {
  expect((await structuredChanges({})).status).toBe(401);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(
    Object.assign(new Error("not a teacher of this work"), { code: "ZD403" }),
  );
  const response = await structuredChanges();
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ code: "not_found" });
  expect(compareStructured).not.toHaveBeenCalled();
  expect(compare).not.toHaveBeenCalled();
});

it.each([
  [{ status: "not_found" }, 404],
  [{ status: "unauthenticated" }, 401],
  [{ status: "too_large" }, 503],
  [{ status: "unavailable", reason: "record_break" }, 503],
])("maps the comparison %j to %i", async (result, status) => {
  reviewRows(2, 4, [2, 4]);
  compare.mockResolvedValueOnce(result);
  expect((await changes()).status).toBe(status);
});

it("answers 404 when the history refuses and 503 for a malformed submission", async () => {
  query.mockResolvedValueOnce(
    rows({ reviewedRevision: "2", reviewedAt: AT, currentRevision: "4" }),
  );
  query.mockResolvedValueOnce(WORK);
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ZD403" }));
  expect((await changes()).status).toBe(404);
  reviewRows(2, 4, [7]);
  expect((await changes()).status).toBe(503);
  expect(compare).not.toHaveBeenCalled();
});

it("refuses a missing session and a wrong media type, and maps the database's refusals", async () => {
  expect((await fetch(`${base()}${DRAFTS}`)).status).toBe(401);
  expect((await fetch(`${base()}/teacher/comment-bank`)).status).toBe(401);
  expect(
    (
      await fetch(`${base()}/teacher/comment-bank/${ID}`, {
        method: "PUT",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ text: "T.", kind: "q" }),
      })
    ).status,
  ).toBe(401);
  expect((await send("POST", DRAFTS, "{}", { "content-type": "text/plain" })).status).toBe(415);
  expect((await send("POST", DRAFTS, "{")).status).toBe(400);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ZD403" }));
  expect((await fetch(`${base()}${DRAFTS}`, { headers: cookie })).status).toBe(404);
  query.mockRejectedValueOnce(new Error("boom"));
  expect((await fetch(`${base()}${DRAFTS}`, { headers: cookie })).status).toBe(503);
  query.mockRejectedValueOnce(new Error("boom"));
  expect(
    (await fetch(`${base()}/works/izmisljeni-rad/changes-since-review`, { headers: cookie }))
      .status,
  ).toBe(503);
});
