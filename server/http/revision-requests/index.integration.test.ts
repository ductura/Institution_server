import { readFileSync } from "node:fs";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createRevisionRequestsRouteFor } from "./index.ts";

type Vector = {
  name: string;
  kind: string;
  request: { params: { action: string }; body?: Record<string, unknown> };
  response: { status: number; body: Record<string, unknown> };
};
const VECTORS = (
  JSON.parse(
    readFileSync(
      new URL("../../contracts/vectors/collaboration.revision-requests.post.json", import.meta.url),
      "utf8",
    ),
  ) as { vectors: Vector[] }
).vectors;
const vector = (name: string) => VECTORS.find((entry) => entry.name === name)!;

const ORIGIN = "https://ductura.example.invalid";
const LABEL = "oznaka-rada-0001";
const TOKEN = "R".repeat(43);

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
      createRevisionRequestsRouteFor({
        withActor: withRefs(withActor, {
          [LABEL]: vector("created").request.body!.documentId as string,
        }),
      }),
    ],
  });
});
afterEach(() => server.close());

function post(
  action: string,
  body: string,
  { token = TOKEN as string | null, type = "application/json", origin = ORIGIN } = {},
) {
  return fetch(`http://127.0.0.1:${server.port}/api/v1/revision-requests/${action}`, {
    method: "POST",
    headers: {
      origin,
      ...(token === null ? {} : { cookie: `__Host-ductus_session=${token}` }),
      "content-type": type,
    },
    body,
  });
}

/** The body of a vector as its canonical JCS bytes (sorted keys, no spaces). */
const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, inner]) => [key, sorted(inner)]),
        )
      : value;
const canonical = (value: unknown) => JSON.stringify(sorted(value));
const bodyOf = (name: string) => canonical(vector(name).request.body);
const withdrawBody = canonical({
  expectedSeq: 1,
  requestId: "8b7a6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c01",
});

it("creates a request on the work a label names, without the work's own id in the answer", async () => {
  const { response, request } = vector("created");
  const documentId = request.body!.documentId as string;
  const row = Object.fromEntries([
    ["request_id", response.body.request_id],
    ["row_seq", "1"],
    ["version", 1],
    ["state", "open"],
    ["due_at", null],
  ]);
  query.mockResolvedValueOnce({ rows: [row], rowCount: 1 });
  const result = await post("create", canonical({ ...request.body, documentId: LABEL }));
  expect(result.status).toBe(200);
  expect(await result.text()).not.toContain(documentId);
  expect(query.mock.calls[0]?.[1]?.[0]).toBe(documentId);
});

it("creates a request: the answer is the one of the vector, under the session of the cookie", async () => {
  const { response, request } = vector("created");
  query.mockResolvedValueOnce({
    rows: [
      {
        request_id: response.body.request_id,
        row_seq: "1",
        version: 1,
        state: "open",
        due_at: null,
      },
    ],
    rowCount: 1,
  });
  const result = await post("create", bodyOf("created"));
  expect(result.status).toBe(200);
  // SRV-8D: the answer always names the due date, null without one.
  expect(await result.json()).toEqual({ ...response.body, due_at: null });
  expect(actor.mock.calls).toEqual([[TOKEN]]);
  expect(query.mock.calls[0]?.[0]).toContain("collaboration.create_revision_request(");
  expect(query.mock.calls[0]?.[1]).toEqual([
    request.body!.documentId,
    canonical(request.body!.anchor),
    request.body!.instruction,
    request.body!.requestedRevision,
    null,
  ]);
});

it("answers a transition with the outcome applied", async () => {
  query.mockResolvedValueOnce({
    rows: [{ outcome: "applied", row_seq: "3", version: 1, state: "responded" }],
    rowCount: 1,
  });
  const result = await post("respond", bodyOf("applied"));
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({
    outcome: "applied",
    row_seq: 3,
    version: 1,
    state: "responded",
  });
});

it("a stale counter is the answer 409 with the current state, not a problem", async () => {
  query.mockResolvedValueOnce({
    rows: [{ outcome: "conflict", row_seq: "3", version: 1, state: "responded" }],
    rowCount: 1,
  });
  const result = await post("withdraw", withdrawBody);
  expect(result.status).toBe(409);
  expect(await result.json()).toEqual({
    outcome: "conflict",
    row_seq: 3,
    version: 1,
    state: "responded",
  });
});

it.each(["listed", "listed-with-due"])(
  "lists the requests with every column named as the contract names it (%s)",
  async (name) => {
    // SRV-8D: every row names the due date of its request, null without one.
    const wanted = (vector(name).response.body.requests as Record<string, unknown>[]).map(
      (entry): Record<string, unknown> => ({ due_at: null, ...entry }),
    );
    const date = (value: unknown) => (value === null ? null : new Date(value as string));
    const big = (value: unknown) => (value === null ? null : String(value));
    const rows = wanted.map((entry) => ({
      ...entry,
      request_row_seq: big(entry.request_row_seq),
      requested_revision: big(entry.requested_revision),
      response_revision: big(entry.response_revision),
      accepted_revision: big(entry.accepted_revision),
      opened_window: date(entry.opened_window),
      response_window: date(entry.response_window),
      closed_window: date(entry.closed_window),
      due_at: date(entry.due_at),
    }));
    query.mockResolvedValueOnce({ rows, rowCount: rows.length });
    const result = await post("list", bodyOf(name));
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ requests: wanted });
    expect(query.mock.calls[0]?.[0]).toContain("collaboration.list_revision_requests_due(");
    expect(result.headers.get("cache-control")).toBe("no-store");
  },
);

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD403", 403, "forbidden"],
  ["ZD409", 409, "not_allowed"],
  ["ZD422", 422, "invalid_input"],
])("the database refusal %s is %i %s", async (code, status, error) => {
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code }));
  const result = await post("withdraw", withdrawBody);
  expect(result.status).toBe(status);
  expect(((await result.json()) as { error: string }).error).toBe(error);
});

it("a failing database is 503 and nothing of the failure leaves", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    query.mockRejectedValueOnce(new Error("secret detail"));
    const result = await post("withdraw", withdrawBody);
    expect(result.status).toBe(503);
    expect(JSON.stringify(await result.json())).not.toContain("secret");
  } finally {
    log.mockRestore();
  }
});

it("a malformed row is 503, never passed on", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    query.mockResolvedValueOnce({ rows: [{ outcome: "other" }], rowCount: 1 });
    expect((await post("withdraw", withdrawBody)).status).toBe(503);
  } finally {
    log.mockRestore();
  }
});

it("an unknown action is 404 before any database work", async () => {
  expect((await post("nepoznato", withdrawBody)).status).toBe(404);
  expect(query).not.toHaveBeenCalled();
});

it("no session cookie is 401 and the database is not asked", async () => {
  expect((await post("withdraw", withdrawBody, { token: null })).status).toBe(401);
  expect(actor).not.toHaveBeenCalled();
});

it("another origin is refused by the layer", async () => {
  const result = await post("withdraw", withdrawBody, { origin: "https://other.example.invalid" });
  expect(result.status).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

it("another media type is 415", async () => {
  expect((await post("withdraw", withdrawBody, { type: "text/plain" })).status).toBe(415);
});

it("a body that is not JSON is 400", async () => {
  expect((await post("withdraw", "{")).status).toBe(400);
});

it.each([
  [
    "spaces, not the canonical bytes",
    `{ "expectedSeq": 1, "requestId": "8b7a6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c01" }`,
  ],
  [
    "an extra key",
    canonical({ expectedSeq: 1, requestId: "8b7a6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c01", x: 1 }),
  ],
  [
    "a duplicate key",
    `{"expectedSeq":1,"expectedSeq":2,"requestId":"8b7a6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c01"}`,
  ],
])("%s is 422", async (_name, text) => {
  const result = await post("withdraw", text);
  expect(result.status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it("a malformed id reads as a foreign one: 403", async () => {
  const result = await post("withdraw", canonical({ expectedSeq: 1, requestId: "nije-id" }));
  expect(result.status).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

it("a body over 16 KiB is 413", async () => {
  expect((await post("withdraw", "x".repeat(16 * 1024 + 1))).status).toBe(413);
  expect(query).not.toHaveBeenCalled();
});

// SRV-8D (dorada-zahtjev-rok): the due date of a revision request.
it("creates a request with a due date: the database gets it and the answer carries it back", async () => {
  const { response, request } = vector("created-with-due");
  query.mockResolvedValueOnce({
    rows: [
      {
        request_id: response.body.request_id,
        row_seq: "5",
        version: 1,
        state: "open",
        due_at: new Date(request.body!.dueAt as string),
      },
    ],
    rowCount: 1,
  });
  const result = await post("create", bodyOf("created-with-due"));
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual(response.body);
  expect(query.mock.calls[0]?.[1]).toEqual([
    request.body!.documentId,
    canonical(request.body!.anchor),
    request.body!.instruction,
    request.body!.requestedRevision,
    request.body!.dueAt,
  ]);
});

it("the database refusing a due date that is not after its present is 422", async () => {
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ZD422" }));
  const result = await post("create", bodyOf("created-with-due"));
  expect(result.status).toBe(422);
  expect(((await result.json()) as { error: string }).error).toBe("invalid_input");
});

it.each([
  ["not a whole minute", "2030-01-15T22:00:30.000Z"],
  ["a 13th month", "2030-13-15T22:00:00.000Z"],
  ["a 30 February", "2030-02-30T22:00:00.000Z"],
  ["in year zero, which PostgreSQL has not", "0000-01-15T22:00:00.000Z"],
  ["without milliseconds", "2030-01-15T22:00:00Z"],
  ["with an offset", "2030-01-15T23:00:00.000+01:00"],
  ["a number", 1894053600000],
  ["null", null],
])("a due date that is %s is 422 before the database", async (_name, dueAt) => {
  const body = { ...vector("created").request.body!, dueAt };
  const result = await post("create", canonical(body));
  expect(result.status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it.each([
  [
    "reopen",
    {
      expectedSeq: 2,
      instruction: "Izmišljena uputa.",
      requestId: "8b7a6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c01",
      requestedRevision: 1,
    },
  ],
  ["withdraw", { expectedSeq: 1, requestId: "8b7a6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c01" }],
  ["list", { documentId: "izmisljeni-rad-0001" }],
])("a due date sent with %s is an extra key: 422 before the database", async (action, body) => {
  const result = await post(action, canonical({ ...body, dueAt: "2030-01-15T22:00:00.000Z" }));
  expect(result.status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it("a due date row that is not a whole minute is 503, never passed on", async () => {
  query.mockResolvedValueOnce({
    rows: [
      {
        request_id: vector("created").response.body.request_id,
        row_seq: "1",
        version: 1,
        state: "open",
        due_at: new Date("2030-01-15T22:00:30.000Z"),
      },
    ],
    rowCount: 1,
  });
  expect((await post("create", bodyOf("created"))).status).toBe(503);
});

/** The key as a client may write it; the database gets it in lowercase. */
const REQUEST_KEY = "6A5B4C3D-2E1F-4A0B-9C8D-7E6F5A4B3C99";
const STORED_KEY = REQUEST_KEY.toLowerCase();

const keyedBody = (requestKey: string) =>
  canonical({ ...vector("created").request.body, requestKey });

it("a create with a key goes to the function that answers a repeat (ARH-S9b)", async () => {
  const { response, request } = vector("created");
  query.mockResolvedValueOnce({
    rows: [
      {
        request_id: response.body.request_id,
        row_seq: "1",
        version: 1,
        state: "open",
        due_at: null,
      },
    ],
    rowCount: 1,
  });
  const answer = await post("create", keyedBody(REQUEST_KEY));
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ ...response.body, due_at: null });
  const [sql, params] = query.mock.calls[0]!;
  expect(sql).toContain(
    "collaboration.create_revision_request_with_key($1, $2::uuid, $3::jsonb, $4, $5::bigint, $6::timestamptz)",
  );
  const sent = request.body!;
  expect(params).toEqual([
    sent.documentId,
    STORED_KEY,
    canonical(sent.anchor),
    sent.instruction,
    sent.requestedRevision,
    null,
  ]);
});

it("the key with other content is 409, a bad key 422 unread (ARH-S9b)", async () => {
  query.mockRejectedValueOnce(Object.assign(new Error("ZD409"), { code: "ZD409" }));
  const answer = await post("create", keyedBody(REQUEST_KEY));
  expect(answer.status).toBe(409);
  expect(((await answer.json()) as { code: string }).code).toBe("not_allowed");
  query.mockReset();
  expect((await post("create", keyedBody("nije-uuid"))).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});
