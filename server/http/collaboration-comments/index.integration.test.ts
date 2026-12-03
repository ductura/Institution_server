import { createHash } from "node:crypto";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createCollaborationCommentsRouteFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const STUDENT = "A".repeat(43);
const TEACHER = "B".repeat(43);
const ID = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c01";
const NODE = "0f1e2d3c-4b5a-4968-8776-655443322110";
const TEXT = "📚 Izmišljeni odlomak rada";
const SNAPSHOT = JSON.stringify({
  nodes: [{ children: [{ marks: [], text: TEXT, type: "text" }], id: NODE, type: "paragraph" }],
  schemaVersion: 1,
});
const HASH = createHash("sha256").update(SNAPSHOT).digest("hex");
const BOX = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c02";
// Keys are in canonical JSON order, as in the v1 fixture above.
const V4_SNAPSHOT = JSON.stringify({
  nodes: [
    {
      children: [
        {
          children: [
            { marks: [], text: "📚 Izmišljeni ", type: "text" },
            { text: "Sadržaj bilješke", type: "footnote" },
            { marks: [], text: "odlomak rada", type: "text" },
          ],
          id: NODE,
          type: "paragraph",
        },
      ],
      id: BOX,
      kind: "lemma",
      type: "box",
    },
  ],
  schemaVersion: 4,
  sources: [],
});
const V4_HASH = createHash("sha256").update(V4_SNAPSHOT).digest("hex");
const INPUT = {
  documentId: "izmisljeni-rad",
  body: "Dopuni izvor.",
  anchor: {
    nodeId: NODE,
    quote: "odlomak",
    startHint: TEXT.indexOf("odlomak"),
    endHint: TEXT.indexOf("odlomak") + "odlomak".length,
    prefix: "Izmišljeni ",
    suffix: " rada",
  },
};

const query = vi.fn<ActorTransaction["query"]>();
const actor = vi.fn<(token: string | null | undefined) => void>();
const withActor: WithActor = (token, run) => {
  actor(token);
  return run({ query: query as ActorTransaction["query"] });
};
let server: Running;

beforeEach(async () => {
  query.mockReset();
  actor.mockReset();
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [createCollaborationCommentsRouteFor({ withActor })],
  });
});
afterEach(() => server.close());

function post(action: string, body: unknown, token = TEACHER, origin = ORIGIN) {
  return fetch(`http://127.0.0.1:${server.port}/api/v1/comments/${action}`, {
    method: "POST",
    headers: {
      origin,
      cookie: `__Host-ductus_session=${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

it.each(["state", "submitted"])(
  "checks an anchor against the %s revision before creating it",
  async (outcome) => {
    query
      .mockResolvedValueOnce({ rows: [{ outcome, hash: HASH, body: SNAPSHOT }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
    const result = await post("create", { ...INPUT, revision: 3 });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ id: ID });
    expect(actor.mock.calls).toEqual([[TEACHER]]);
    expect(query.mock.calls).toEqual([
      [expect.stringContaining("collaboration.read_live_state("), [INPUT.documentId]],
      [
        expect.stringContaining("collaboration.create_revision_comment("),
        [INPUT.documentId, INPUT.body, JSON.stringify(INPUT.anchor), 3],
      ],
    ]);
  },
);

it("checks a V4 submitted anchor on text after an inline atom inside a box", async () => {
  query
    .mockResolvedValueOnce({
      rows: [{ outcome: "submitted", hash: V4_HASH, body: V4_SNAPSHOT }],
      rowCount: 1,
    })
    .mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
  const result = await post("create", { ...INPUT, revision: 3 });
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ id: ID });
  expect(actor.mock.calls).toEqual([[TEACHER]]);
  expect(query.mock.calls).toEqual([
    [expect.stringContaining("collaboration.read_live_state("), [INPUT.documentId]],
    [
      expect.stringContaining("collaboration.create_revision_comment("),
      [INPUT.documentId, INPUT.body, JSON.stringify(INPUT.anchor), 3],
    ],
  ]);
});

it.each([{ nodeId: BOX }, { prefix: "Sadržaj bilješke" }, { endHint: INPUT.anchor.endHint + 1 }])(
  "rejects an incorrect V4 text anchor (%j)",
  async (change) => {
    query.mockResolvedValueOnce({
      rows: [{ outcome: "submitted", hash: V4_HASH, body: V4_SNAPSHOT }],
      rowCount: 1,
    });
    const result = await post("create", {
      ...INPUT,
      anchor: { ...INPUT.anchor, ...change },
      revision: 3,
    });
    expect(result.status).toBe("endHint" in change ? 422 : 409);
    expect(query).toHaveBeenCalledTimes("endHint" in change ? 0 : 1);
  },
);

it.each([
  { hash: "0".repeat(64), body: V4_SNAPSHOT },
  {
    hash: createHash("sha256")
      .update(V4_SNAPSHOT + " ")
      .digest("hex"),
    body: V4_SNAPSHOT + " ",
  },
])("rejects an unverified V4 submitted snapshot before writing", async ({ hash, body }) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    query.mockResolvedValueOnce({ rows: [{ outcome: "submitted", hash, body }], rowCount: 1 });
    expect((await post("create", { ...INPUT, revision: 3 })).status).toBe(503);
    expect(query).toHaveBeenCalledTimes(1);
  } finally {
    log.mockRestore();
  }
});

it.each([{ quote: "odsjeci" }, { nodeId: ID }, { prefix: "drukčiji " }])(
  "refuses an anchor that no longer matches the revision (%j)",
  async (change) => {
    query.mockResolvedValueOnce({
      rows: [{ outcome: "state", hash: HASH, body: SNAPSHOT }],
      rowCount: 1,
    });
    const result = await post("create", { ...INPUT, anchor: { ...INPUT.anchor, ...change } });
    expect(result.status).toBe(409);
    expect(query).toHaveBeenCalledTimes(1);
  },
);

it("creates a general comment without reading the work", async () => {
  query.mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
  expect((await post("create", { ...INPUT, anchor: null, revision: 1 })).status).toBe(200);
  expect(query.mock.calls).toEqual([
    [
      expect.stringContaining("collaboration.create_revision_comment("),
      [INPUT.documentId, INPUT.body, null, 1],
    ],
  ]);
});

// INT-15-SRV: the revision is optional in the body; the database requires it of
// a teacher and checks that it exists and is the caller's to read (ZD422).
it("passes no revision as null and leaves the decision to the database", async () => {
  query.mockRejectedValueOnce(Object.assign(new Error("private detail"), { code: "ZD422" }));
  const result = await post("create", { ...INPUT, anchor: null });
  expect(result.status).toBe(422);
  expect(await result.json()).toMatchObject({ code: "invalid_input" });
  expect(query.mock.calls).toEqual([
    [
      expect.stringContaining("collaboration.create_revision_comment("),
      [INPUT.documentId, INPUT.body, null, null],
    ],
  ]);
});

it.each([0, -1, 1.5, "3", null, Number.MAX_SAFE_INTEGER + 1])(
  "refuses the revision %j before the database",
  async (revision) => {
    expect((await post("create", { ...INPUT, anchor: null, revision })).status).toBe(422);
    expect(actor).not.toHaveBeenCalled();
  },
);

it.each([
  ["reply", { threadId: ID, body: INPUT.body }],
  ["list", { documentId: INPUT.documentId }],
] as const)("refuses a revision in a %s body", async (action, payload) => {
  expect((await post(action, { ...payload, revision: 1 })).status).toBe(422);
  expect(actor).not.toHaveBeenCalled();
});

it.each([
  [{ outcome: "empty" }, 409],
  [{ outcome: "state", hash: "0".repeat(64), body: SNAPSHOT }, 503],
] as const)("does not write a comment without a verifiable revision", async (revision, status) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    query.mockResolvedValueOnce({ rows: [revision], rowCount: 1 });
    expect((await post("create", INPUT)).status).toBe(status);
    expect(query).toHaveBeenCalledTimes(1);
  } finally {
    log.mockRestore();
  }
});

it("lists shared comments under each session with no cache", async () => {
  const window = "2026-11-03T10:05:00.000Z";
  const comment = {
    threadId: ID,
    commentId: ID,
    position: 1,
    authorRole: "teacher",
    isOwn: false,
    body: INPUT.body,
    anchor: null,
    state: "open",
    createdWindow: window,
    deletedWindow: null,
  };
  for (const token of [TEACHER, STUDENT]) {
    const expected = [
      { ...comment, isOwn: token === TEACHER, revision: 3, kind: "must", mandatory: true },
      {
        ...comment,
        position: 2,
        isOwn: token === STUDENT,
        revision: 3,
        kind: null,
        mandatory: false,
      },
      { ...comment, threadId: ID.replace("01", "02"), revision: null, kind: "q", mandatory: false },
    ];
    // node-postgres gives a bigint as a string.
    query.mockResolvedValueOnce({
      rows: expected.map((row) => ({
        ...row,
        createdWindow: new Date(window),
        revision: row.revision === null ? null : String(row.revision),
      })),
      rowCount: 3,
    });
    const result = await post("list", { documentId: INPUT.documentId }, token);
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(await result.json()).toEqual({ comments: expected });
  }
  expect(actor.mock.calls).toEqual([[TEACHER], [STUDENT]]);
  expect(query.mock.calls).toEqual(
    Array(2).fill([expect.stringContaining("collaboration.list_comments("), [INPUT.documentId]]),
  );
});

it.each([
  ["reply", { threadId: ID, body: INPUT.body }, "reply_comment", [ID, INPUT.body], 200],
  ["resolve", { threadId: ID }, "resolve_thread", [ID], 204],
  ["reopen", { threadId: ID }, "reopen_thread", [ID], 204],
  ["delete", { commentId: ID }, "delete_comment", [ID], 204],
] as const)("routes %s to its own RPC", async (action, payload, rpc, args, status) => {
  query.mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
  const result = await post(action, payload, STUDENT);
  expect(result.status).toBe(status);
  expect(query.mock.calls).toEqual([[expect.stringContaining(`collaboration.${rpc}(`), args]]);
});

it("rejects cross-origin, anonymous, unknown actions and bodies for a different action", async () => {
  expect((await post("create", INPUT, TEACHER, "https://drugi.invalid")).status).toBe(403);
  expect((await post("create", INPUT, "")).status).toBe(401);
  expect((await post("toString", INPUT)).status).toBe(404);
  expect((await post("list", INPUT)).status).toBe(422);
  expect((await post("create", { ...INPUT, authorRole: "teacher" })).status).toBe(422);
  expect((await post("create", { ...INPUT, body: "Dopuni\u0000izvor." })).status).toBe(422);
  expect((await post("create", { ...INPUT, anchor: undefined })).status).toBe(422);
  expect(actor).not.toHaveBeenCalled();
});

it.each(["create", "list"])("uses the database's access decision for %s", async (action) => {
  query.mockRejectedValueOnce(Object.assign(new Error("private detail"), { code: "ZD403" }));
  const result = await post(action, action === "create" ? INPUT : { documentId: INPUT.documentId });
  expect(result.status).toBe(403);
  expect(await result.json()).toMatchObject({ code: "forbidden" });
  expect(query).toHaveBeenCalledTimes(1);
});
