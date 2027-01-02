import { createHash } from "node:crypto";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createCollaborationCommentsRouteFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const STUDENT = "A".repeat(43);
const TEACHER = "B".repeat(43);
const ID = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c01";
const NODE = "0f1e2d3c-4b5a-4968-8776-655443322110";
const TEXT = "📚 Izmišljeni odlomak rada";
const LABEL = "oznaka-rada-0001";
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
    routes: [
      createCollaborationCommentsRouteFor({
        withActor: withRefs(withActor, { [LABEL]: INPUT.documentId }),
      }),
    ],
  });
});
afterEach(() => server.close());

function post(action: string, body: unknown, token = TEACHER, origin = ORIGIN, shown?: string) {
  return fetch(`http://127.0.0.1:${server.port}/api/v1/comments/${action}`, {
    method: "POST",
    headers: {
      origin,
      cookie: `__Host-ductus_session=${token}`,
      "content-type": "application/json",
      ...(shown === undefined ? {} : { "ductus-shown-state": shown }),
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

it("creates a comment on the work a label names, without the work's own id in the answer", async () => {
  query
    .mockResolvedValueOnce({
      rows: [{ outcome: "state", hash: HASH, body: SNAPSHOT }],
      rowCount: 1,
    })
    .mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
  const result = await post("create", { ...INPUT, documentId: LABEL, revision: 3 });
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ id: ID });
  expect(query.mock.calls).toEqual([
    [expect.stringContaining("collaboration.read_live_state("), [INPUT.documentId]],
    [
      expect.stringContaining("collaboration.create_revision_comment("),
      [INPUT.documentId, INPUT.body, JSON.stringify(INPUT.anchor), 3],
    ],
  ]);
});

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

it.each(["must", "sugg", "q", "praise"])(
  "passes the teacher kind %s and a checked revision",
  async (kind) => {
    query.mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
    expect((await post("create", { ...INPUT, anchor: null, revision: 3, kind })).status).toBe(200);
    expect(query.mock.calls).toEqual([
      [
        expect.stringContaining("collaboration.create_typed_comment("),
        [INPUT.documentId, INPUT.body, null, 3, kind, null, null],
      ],
    ]);
  },
);

it.each([{ kind: "q" }, { kind: null, revision: 1 }, { kind: "other", revision: 1 }])(
  "rejects malformed typed comments before reading (%j)",
  async (changes) => {
    expect((await post("create", { ...INPUT, ...changes })).status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  },
);

it("keeps an empty replacement when a teacher supplies a kind and suggestion", async () => {
  query
    .mockResolvedValueOnce({
      rows: [{ outcome: "state", hash: HASH, body: SNAPSHOT }],
      rowCount: 1,
    })
    .mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
  expect(
    (await post("create", { ...INPUT, revision: 3, kind: "sugg", suggestion: "" })).status,
  ).toBe(200);
  expect(query.mock.calls).toEqual([
    [expect.stringContaining("collaboration.read_live_state("), [INPUT.documentId]],
    [
      expect.stringContaining("collaboration.create_typed_comment("),
      [INPUT.documentId, INPUT.body, JSON.stringify(INPUT.anchor), 3, "sugg", "", HASH],
    ],
  ]);
});

// ED-D-PRIJEDLOG-SRV: the thread and its suggestion in one call, bound to the
// live state the anchor was checked on; an empty text is a suggestion too.
it.each(["drugi odlomak", ""])(
  "creates a thread with the suggestion %j on the checked state",
  async (suggestion) => {
    query
      .mockResolvedValueOnce({
        rows: [{ outcome: "state", hash: HASH, body: SNAPSHOT }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
    const result = await post("create", { ...INPUT, revision: 3, suggestion });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ id: ID });
    expect(query.mock.calls).toEqual([
      [expect.stringContaining("collaboration.read_live_state("), [INPUT.documentId]],
      [
        expect.stringContaining("collaboration.create_suggestion_comment("),
        [INPUT.documentId, INPUT.body, JSON.stringify(INPUT.anchor), 3, suggestion, HASH],
      ],
    ]);
  },
);

it("writes no suggestion when the anchor no longer matches", async () => {
  query.mockResolvedValueOnce({
    rows: [{ outcome: "state", hash: HASH, body: SNAPSHOT }],
    rowCount: 1,
  });
  const anchor = { ...INPUT.anchor, quote: "odsjeci" };
  expect((await post("create", { ...INPUT, anchor, suggestion: "x" })).status).toBe(409);
  expect(query).toHaveBeenCalledTimes(1);
});

it("creates a typed suggestion and comment atomically for the exact shared revision", async () => {
  query
    .mockResolvedValueOnce({
      rows: [
        { outcome: "shared", content_hash: HASH, body: SNAPSHOT, revision: "3", attempt: null },
      ],
      rowCount: 1,
    })
    .mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
  const result = await post(
    "create",
    { ...INPUT, revision: 3, suggestion: "drugi", kind: "sugg" },
    TEACHER,
    ORIGIN,
    `shared:${HASH}`,
  );
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ id: ID });
  expect(query.mock.calls).toEqual([
    [expect.stringContaining("collaboration.read_teacher_live_state("), [INPUT.documentId, null]],
    [
      expect.stringContaining("collaboration.create_shared_suggestion_comment("),
      [INPUT.documentId, INPUT.body, JSON.stringify(INPUT.anchor), 3, "drugi", HASH, "sugg"],
    ],
  ]);
});

it.each([
  { outcome: "submitted", content_hash: HASH, body: SNAPSHOT, revision: "3", attempt: 2 },
  { outcome: "shared", content_hash: HASH, body: SNAPSHOT, revision: "4", attempt: null },
  { outcome: "empty", content_hash: null, body: null, revision: null, attempt: null },
])("conflicts without a legacy write for a stale shared proof %#", async (row) => {
  query.mockResolvedValueOnce({ rows: [row], rowCount: 1 });
  const result = await post(
    "create",
    { ...INPUT, revision: 3, suggestion: "drugi" },
    TEACHER,
    ORIGIN,
    `shared:${HASH}`,
  );
  expect(result.status).toBe(409);
  expect(query).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("collaboration.read_teacher_live_state("),
    [INPUT.documentId, null],
  );
});

it("creates a v4 suggestion in a box, preserving the inline atom before its quote", async () => {
  query
    .mockResolvedValueOnce({
      rows: [{ outcome: "state", hash: V4_HASH, body: V4_SNAPSHOT }],
      rowCount: 1,
    })
    .mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
  const result = await post("create", { ...INPUT, revision: 3, suggestion: "drugi" });
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ id: ID });
  expect(query.mock.calls).toEqual([
    [expect.stringContaining("collaboration.read_live_state("), [INPUT.documentId]],
    [
      expect.stringContaining("collaboration.create_suggestion_comment("),
      [INPUT.documentId, INPUT.body, JSON.stringify(INPUT.anchor), 3, "drugi", V4_HASH],
    ],
  ]);
});

it("writes no v4 suggestion whose quote crosses an inline atom", async () => {
  query.mockResolvedValueOnce({
    rows: [{ outcome: "state", hash: V4_HASH, body: V4_SNAPSHOT }],
    rowCount: 1,
  });
  const quote = "Izmišljeni odlomak";
  const anchor = {
    ...INPUT.anchor,
    startHint: 3,
    endHint: 3 + quote.length,
    quote,
    prefix: "📚 ",
    suffix: " rada",
  };
  expect(
    (await post("create", { ...INPUT, anchor, revision: 3, suggestion: "drugi" })).status,
  ).toBe(409);
  expect(query).toHaveBeenCalledTimes(1);
});

it.each([
  ["a line break", "drugi\nodlomak"],
  ["a control character", "drugi\u0007odlomak"],
  ["a bidi character", "drugi\u202eodlomak"],
  ["a text not in NFC", "e\u0301"],
  ["2001 code points", "📚".repeat(2001)],
  ["a number", 7],
  ["null", null],
])("refuses a suggestion with %s before the database", async (_what, suggestion) => {
  expect((await post("create", { ...INPUT, revision: 3, suggestion })).status).toBe(422);
  expect(actor).not.toHaveBeenCalled();
});

it.each([
  ["create", { ...INPUT, anchor: null, revision: 3 }],
  ["reply", { threadId: ID, body: INPUT.body }],
  ["list", { documentId: INPUT.documentId }],
] as const)("refuses a suggestion in a %s body it does not belong to", async (action, payload) => {
  expect((await post(action, { ...payload, suggestion: "drugi" })).status).toBe(422);
  expect(actor).not.toHaveBeenCalled();
});

it.each([
  ["ZD403", 403, "forbidden"],
  ["ZD409", 409, "conflict"],
  ["ZD422", 422, "invalid_input"],
] as const)("answers the database's %s for a suggestion as %i", async (code, status, problem) => {
  query
    .mockResolvedValueOnce({
      rows: [{ outcome: "state", hash: HASH, body: SNAPSHOT }],
      rowCount: 1,
    })
    .mockRejectedValueOnce(Object.assign(new Error("private detail"), { code }));
  const result = await post("create", { ...INPUT, revision: 3, suggestion: "drugi odlomak" });
  expect(result.status).toBe(status);
  expect(await result.json()).toMatchObject({ code: problem });
  expect(query).toHaveBeenCalledTimes(2);
});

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

const LIST_WINDOW = "2026-11-03T10:05:00.000Z";
const ASSIGNMENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWNER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const base = {
  threadId: ID,
  commentId: ID,
  position: 1,
  authorRole: "teacher",
  isOwn: false,
  body: INPUT.body,
  anchor: null,
  state: "open",
  createdWindow: LIST_WINDOW,
  deletedWindow: null,
};
/** What list_comments returns: no derived field (round, mandatory) is in a row. */
const listRows = (items: { kind: string | null; revision: number | null }[]) => ({
  rows: items.map((item) => ({
    ...base,
    createdWindow: new Date(LIST_WINDOW),
    kind: item.kind,
    // node-postgres gives a bigint as a string.
    revision: item.revision === null ? null : String(item.revision),
  })),
  rowCount: items.length,
});
const some = (rows: Record<string, unknown>[]) => ({ rows, rowCount: rows.length });
// Handed in: revision 1, revision 2 (then withdrawn); a checkpoint is not here.
const HISTORY = [
  { kind: "submission", revision: "1" },
  { kind: "submission", revision: "2" },
  { kind: "withdrawal", revision: "2" },
];

// SRV-ED-KOM-POTVRDA: confirmed comes from the database as it is (D47).
// SRV-ED-KOM-VISE-MJESTA: so do the further places, also (D56).
const FURTHER_PLACE = {
  nodeId: "7b1c2d3e-4f50-4a61-8b72-9c8d0e1f2a3b",
  quote: "drugo mjesto",
  prefix: "",
  suffix: "",
  startHint: 4,
  endHint: 16,
};
// ED-OGL-18-MJESTO-SRV: and the title or whole node of a thread, place.
const NAMED_PLACE = {
  type: "node",
  nodeId: "7b1c2d3e-4f50-4a61-8b72-9c8d0e1f2a3b",
  quote: "Izmišljeni odlomak.",
} as const;
// ED-D-PRIJEDLOG-SRV: the suggestion written with a thread, in its three columns.
const SUGGESTION = {
  suggestionId: "5c4b3a29-1807-4f6e-9d5c-4b3a29180701",
  text: "drugi odlomak",
  state: "accepted",
} as const;
// OC-22: and the criterion a teacher linked to a thread.
const CRITERION = { rubricVersion: 3, criterionId: "sources", title: "Izvori" } as const;
const THREADS = [
  {
    kind: "must",
    revision: 3,
    round: 3,
    mandatory: true,
    confirmed: true,
    also: [FURTHER_PLACE],
    place: null,
    criterion: CRITERION,
    suggestion: SUGGESTION,
  },
  {
    kind: "q",
    revision: 2,
    round: 2,
    mandatory: false,
    confirmed: false,
    also: [],
    place: NAMED_PLACE,
    criterion: null,
    suggestion: null,
  },
  {
    kind: null,
    revision: 1,
    round: 1,
    mandatory: false,
    confirmed: false,
    also: [],
    place: null,
    criterion: null,
    suggestion: null,
  },
  {
    kind: "must",
    revision: null,
    round: null,
    mandatory: true,
    confirmed: false,
    also: [],
    place: null,
    criterion: null,
    suggestion: null,
  },
] as const;
const expectedList = (isOwn: boolean) =>
  THREADS.map((t, i) => ({
    ...base,
    threadId: ID.replace("01", `0${i + 1}`),
    isOwn,
    createdWindow: LIST_WINDOW,
    ...t,
  }));
const listedRows = () =>
  some(
    expectedList(false).map(({ round: _round, mandatory: _mandatory, suggestion, ...row }) => ({
      ...row,
      suggestionId: suggestion?.suggestionId ?? null,
      suggestionText: suggestion?.text ?? null,
      suggestionState: suggestion?.state ?? null,
      createdWindow: new Date(LIST_WINDOW),
      // node-postgres gives a bigint as a string.
      revision: row.revision === null ? null : String(row.revision),
    })),
  );

// ED-KOM-OBAVEZNO-KRUG: mandatory comes from the kind (must), round from the
// submissions below the thread's revision (D53), for either reader.
it.each([
  [
    "teacher",
    TEACHER,
    [some([{ assignmentId: ASSIGNMENT, studentId: OWNER }]), some(HISTORY)],
    [
      ["app.teacher_work_get(", [INPUT.documentId]],
      ["app.teacher_submission_history(", [ASSIGNMENT, OWNER]],
    ],
  ],
  [
    "student",
    STUDENT,
    [some([]), some([{ assignmentId: ASSIGNMENT }]), some(HISTORY)],
    [
      ["app.teacher_work_get(", [INPUT.documentId]],
      ["app.student_workspace()", [INPUT.documentId]],
      ["app.my_submission_history(", [ASSIGNMENT]],
    ],
  ],
  [
    "student of a mentored work",
    STUDENT,
    [some([]), some([]), some([{ assignmentId: ASSIGNMENT }]), some(HISTORY)],
    [
      ["app.teacher_work_get(", [INPUT.documentId]],
      ["app.student_workspace()", [INPUT.documentId]],
      ["app.student_mentored_workspace()", [INPUT.documentId]],
      ["app.my_submission_history(", [ASSIGNMENT]],
    ],
  ],
] as const)(
  "lists comments of a %s with the derived round and mandatory",
  async (_who, token, replies, calls) => {
    query.mockResolvedValueOnce(listedRows());
    for (const reply of replies) query.mockResolvedValueOnce(reply);
    const result = await post("list", { documentId: INPUT.documentId }, token);
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(await result.json()).toEqual({ comments: expectedList(false) });
    expect(actor.mock.calls).toEqual([[token]]);
    expect(query.mock.calls).toEqual([
      [expect.stringContaining("collaboration.list_comments_v4("), [INPUT.documentId]],
      ...calls.map(([rpc, args]) => [expect.stringContaining(rpc), args]),
    ]);
  },
);

it("lists a pending suggestion with its thread and null on a row without one", async () => {
  query.mockResolvedValueOnce(
    some([
      {
        ...base,
        createdWindow: new Date(LIST_WINDOW),
        kind: null,
        revision: null,
        suggestionId: SUGGESTION.suggestionId,
        suggestionText: "",
        suggestionState: "pending",
      },
      {
        ...base,
        position: 2,
        createdWindow: new Date(LIST_WINDOW),
        kind: null,
        revision: null,
        suggestionId: null,
        suggestionText: null,
        suggestionState: null,
      },
    ]),
  );
  const result = await post("list", { documentId: INPUT.documentId });
  expect(result.status).toBe(200);
  const { comments } = (await result.json()) as { comments: Record<string, unknown>[] };
  expect(comments.map((comment) => comment.suggestion)).toEqual([
    { suggestionId: SUGGESTION.suggestionId, text: "", state: "pending" },
    null,
  ]);
  expect(comments[0]).not.toHaveProperty("suggestionId");
});

it("reads no submissions when no thread has a revision", async () => {
  query.mockResolvedValueOnce(listRows([{ kind: "must", revision: null }]));
  const result = await post("list", { documentId: INPUT.documentId });
  expect(result.status).toBe(200);
  expect(query).toHaveBeenCalledTimes(1);
  expect(((await result.json()) as { comments: unknown[] }).comments).toMatchObject([
    { round: null, mandatory: true },
  ]);
});

it("leaves the round null when no reader knows the work's submissions", async () => {
  query
    .mockResolvedValueOnce(listRows([{ kind: null, revision: 2 }]))
    .mockResolvedValueOnce(some([]))
    .mockResolvedValueOnce(some([]))
    .mockResolvedValueOnce(some([]));
  const result = await post("list", { documentId: INPUT.documentId });
  expect(result.status).toBe(200);
  expect(query).toHaveBeenCalledTimes(4);
  expect(((await result.json()) as { comments: unknown[] }).comments).toMatchObject([
    { round: null, mandatory: false },
  ]);
});

it.each([
  [[{ kind: "checkpoint", revision: "1" }]],
  [[{ kind: "submission", revision: "0" }]],
  [[{ kind: "submission", revision: 1 }]],
])("answers 503 for the submission rows %j", async (history) => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    query
      .mockResolvedValueOnce(listRows([{ kind: null, revision: 2 }]))
      .mockResolvedValueOnce(some([{ assignmentId: ASSIGNMENT, studentId: OWNER }]))
      .mockResolvedValueOnce(some(history));
    expect((await post("list", { documentId: INPUT.documentId })).status).toBe(503);
  } finally {
    log.mockRestore();
  }
});

it.each([
  ["reply", { threadId: ID, body: INPUT.body }, "reply_comment", [ID, INPUT.body], 200],
  ["reopen", { threadId: ID }, "reopen_thread", [ID], 204],
  ["delete", { commentId: ID }, "delete_comment", [ID], 204],
] as const)("routes %s to its own RPC", async (action, payload, rpc, args, status) => {
  query.mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
  const result = await post(action, payload, STUDENT);
  expect(result.status).toBe(status);
  expect(query.mock.calls).toEqual([[expect.stringContaining(`collaboration.${rpc}(`), args]]);
});

it("resolves a teacher's thread through the teacher's RPC", async () => {
  query.mockResolvedValue(some([]));
  expect((await post("resolve", { threadId: ID })).status).toBe(204);
  expect(query.mock.calls).toEqual([
    [expect.stringContaining("collaboration.own_thread_to_resolve("), [ID]],
    [expect.stringContaining("collaboration.resolve_thread("), [ID]],
  ]);
});

// OC-40: the student resolves with a changed text or with an explanation.
const placed = (quote: string, nodeId = NODE) => ({ ...INPUT.anchor, nodeId, quote });
const state = (body = SNAPSHOT, hash = HASH) => some([{ outcome: "state", hash, body }]);
it.each([
  ["the quote still stands", [placed("odlomak")], state(), false],
  ["the quote is gone", [placed("stari tekst")], state(), true],
  ["the block is gone", [placed("odlomak", BOX)], state(), true],
  ["one of two places still stands", [placed("stari tekst"), placed("odlomak")], state(), false],
  ["no text is saved", [placed("odlomak")], some([{ outcome: "empty" }]), false],
] as const)("tells the database whether the text changed: %s", async (_when, anchors, read, to) => {
  query
    .mockResolvedValueOnce(some([{ documentId: INPUT.documentId, explained: false, anchors }]))
    .mockResolvedValueOnce(read)
    .mockResolvedValueOnce(some([]));
  expect((await post("resolve", { threadId: ID }, STUDENT)).status).toBe(204);
  expect(query.mock.calls.slice(1)).toEqual([
    [expect.stringContaining("collaboration.read_live_state("), [INPUT.documentId]],
    [expect.stringContaining("collaboration.resolve_own_thread("), [ID, to]],
  ]);
});

it.each([
  ["an explained thread", true, [INPUT.anchor]],
  ["a comment without a place in the text", false, []],
])("does not read the text for %s", async (_when, explained, anchors) => {
  query
    .mockResolvedValueOnce(some([{ documentId: INPUT.documentId, explained, anchors }]))
    .mockResolvedValueOnce(some([]));
  expect((await post("resolve", { threadId: ID }, STUDENT)).status).toBe(204);
  expect(query.mock.calls[1]).toEqual([
    expect.stringContaining("collaboration.resolve_own_thread("),
    [ID, false],
  ]);
});

it("answers 422 without a change or an explanation and 503 when the text cannot be vouched for", async () => {
  const own = some([{ documentId: INPUT.documentId, explained: false, anchors: [INPUT.anchor] }]);
  query
    .mockResolvedValueOnce(own)
    .mockResolvedValueOnce(state())
    .mockRejectedValueOnce(Object.assign(new Error("private detail"), { code: "ZD422" }));
  const refused = await post("resolve", { threadId: ID }, STUDENT);
  expect([refused.status, await refused.json()]).toMatchObject([422, { code: "invalid_input" }]);

  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    query.mockReset();
    query.mockResolvedValueOnce(own).mockResolvedValueOnce(state(SNAPSHOT, "0".repeat(64)));
    expect((await post("resolve", { threadId: ID }, STUDENT)).status).toBe(503);
    expect(query).toHaveBeenCalledTimes(2);
  } finally {
    log.mockRestore();
  }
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

const guarded = (body: unknown, proof = `live:${HASH}`) =>
  post("create", body, TEACHER, ORIGIN, proof);

it("does not downgrade malformed or incomplete comment proofs to legacy writes", async () => {
  for (const proof of ["", "live:abc", `draft:${HASH}`, `live:${HASH}, live:${HASH}`]) {
    expect((await guarded({ ...INPUT, revision: 1 }, proof)).status).toBe(422);
  }
  expect((await guarded(INPUT)).status).toBe(422);
  expect(
    (await post("list", { documentId: INPUT.documentId }, TEACHER, ORIGIN, `live:${HASH}`)).status,
  ).toBe(422);
  expect(actor).not.toHaveBeenCalled();
});

it("checks a submitted general comment in the same actor transaction as the insert", async () => {
  query
    .mockResolvedValueOnce({ rows: [{ matched: true }], rowCount: 1 })
    .mockResolvedValueOnce({ rows: [{ id: ID }], rowCount: 1 });
  expect((await guarded({ ...INPUT, anchor: null, revision: 2 }, `submitted:${HASH}`)).status).toBe(
    200,
  );
  expect(actor).toHaveBeenCalledOnce();
  expect(query.mock.calls[0]?.[0]).toContain("collaboration.guard_shown_comment");
  expect(query.mock.calls[0]?.[1]).toEqual([INPUT.documentId, 2, true, HASH]);
  expect(query.mock.calls[1]?.[0]).toContain("collaboration.create_revision_comment");
});

it("rejects a stale hash even when the quote still matches", async () => {
  query.mockResolvedValueOnce({
    rows: [{ outcome: "state", hash: HASH, body: SNAPSHOT }],
    rowCount: 1,
  });
  const result = await guarded({ ...INPUT, revision: 2, kind: "q" }, `live:${"f".repeat(64)}`);
  expect(result.status).toBe(409);
  expect(query).toHaveBeenCalledOnce();
});

it("does not create a typed suggestion after a concurrent revision change", async () => {
  query
    .mockResolvedValueOnce({
      rows: [{ outcome: "state", hash: HASH, body: SNAPSHOT }],
      rowCount: 1,
    })
    .mockRejectedValueOnce({ code: "ZD409" });
  const result = await guarded({ ...INPUT, revision: 2, suggestion: "primjer", kind: "must" });
  expect(result.status).toBe(409);
  expect(query.mock.calls[1]?.[1]).toEqual([INPUT.documentId, 2, false, HASH]);
  expect(query).toHaveBeenCalledTimes(2);
});

/** The key as a client may write it; the database gets it in lowercase. */
const REQUEST_KEY = "6A5B4C3D-2E1F-4A0B-9C8D-7E6F5A4B3C99";
const STORED_KEY = REQUEST_KEY.toLowerCase();
const TAKE_KEY =
  "SELECT outcome_id AS id FROM collaboration.take_work_request_key($1, $2, $3::uuid, $4::jsonb)";
const RECORD_KEY = "SELECT collaboration.record_work_request_key($1, $2, $3::uuid, $4::uuid)";

const KEYED = { ...INPUT, revision: 3, requestKey: REQUEST_KEY };
const answerRow = (value: Record<string, unknown>) =>
  query.mockResolvedValueOnce({ rows: [value], rowCount: 1 });

it("a new key is taken before the comment and its outcome recorded after it (ARH-S9b)", async () => {
  answerRow({ id: null });
  answerRow({ outcome: "state", hash: HASH, body: SNAPSHOT });
  answerRow({ id: ID });
  answerRow({});
  const result = await post("create", KEYED);
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ id: ID });
  // One transaction for all four: a failure takes the key back with the comment.
  expect(actor.mock.calls).toEqual([[TEACHER]]);
  const action = "collaboration.comments.create";
  expect(query.mock.calls).toEqual([
    [TAKE_KEY, [action, INPUT.documentId, STORED_KEY, expect.any(String)]],
    [expect.stringContaining("collaboration.read_live_state("), [INPUT.documentId]],
    [
      expect.stringContaining("collaboration.create_revision_comment("),
      [INPUT.documentId, INPUT.body, JSON.stringify(INPUT.anchor), 3],
    ],
    [RECORD_KEY, [action, INPUT.documentId, STORED_KEY, ID]],
  ]);
  expect(JSON.parse(query.mock.calls[0]![1]![3] as string)).toEqual({ ...INPUT, revision: 3 });
});

it("a repeated create answers the first comment without writing (ARH-S9b)", async () => {
  answerRow({ id: ID });
  const result = await post("create", KEYED);
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ id: ID });
  expect(query.mock.calls.map(([sql]) => sql)).toEqual([TAKE_KEY]);
});

it("an anchor that no longer stands is refused and its key not recorded (ARH-S9b)", async () => {
  answerRow({ id: null });
  answerRow({ outcome: "state", hash: HASH, body: SNAPSHOT });
  const moved = { ...KEYED, anchor: { ...INPUT.anchor, quote: "odsjeci" } };
  expect((await post("create", moved)).status).toBe(409);
  expect(query).toHaveBeenCalledTimes(2);
});

it("a reply with a key goes to the function that answers a repeat (ARH-S9b)", async () => {
  answerRow({ id: ID });
  const result = await post("reply", { threadId: ID, body: "Odgovor.", requestKey: REQUEST_KEY });
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ id: ID });
  expect(query.mock.calls).toEqual([
    [
      "SELECT collaboration.reply_comment_with_key($1, $2::uuid, $3) AS id",
      [ID, STORED_KEY, "Odgovor."],
    ],
  ]);
});

it.each([
  ["create", KEYED],
  ["reply", { threadId: ID, body: "Odgovor.", requestKey: REQUEST_KEY }],
])(
  "%s: the key with other content is 409, a bad key 422 unread (ARH-S9b)",
  async (action, body) => {
    query.mockRejectedValueOnce(Object.assign(new Error("ZD409"), { code: "ZD409" }));
    expect((await post(action, body)).status).toBe(409);
    query.mockReset();
    expect((await post(action, { ...body, requestKey: "nije-uuid" })).status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  },
);
