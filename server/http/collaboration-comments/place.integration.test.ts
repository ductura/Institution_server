// SRV-ED-KOM-VISE-MJESTA (D56): the edge of POST /api/v1/comment-places over a
// stand-in transaction: what reaches the database, in which order, and what
// does not.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { ADD_PLACE, createCommentPlaceRouteFor } from "./place.ts";

const ORIGIN = "https://ductura.example.invalid";
const TEACHER = "B".repeat(43);
const THREAD = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c01";
const DOCUMENT = "izmisljeni-rad-0001";
const LABEL = "oznaka-rada-0001";
const NODE = "7b1c2d3e-4f50-4a61-8b72-9c8d0e1f2a3b";
const ANCHOR = { nodeId: NODE, quote: "drugo", prefix: "", suffix: "", startHint: 0, endHint: 5 };
const BODY = { anchor: ANCHOR, documentId: DOCUMENT, threadId: THREAD };
const LIVE =
  "SELECT outcome, content_hash AS hash, body FROM collaboration.read_live_state($1, NULL)";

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
    routes: [createCommentPlaceRouteFor({ withActor: withRefs(withActor, { [LABEL]: DOCUMENT }) })],
  });
});
afterEach(() => server.close());

function post(body: unknown, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${server.port}/api/v1/comment-places`, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      cookie: `__Host-ductus_session=${TEACHER}`,
      "content-type": "application/json",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const refusal = (code: string) =>
  Object.assign(new Error("refused"), { code }) as Error & { code: string };

it("adds the place through the RPC first, then reads the text to check the anchor", async () => {
  query.mockResolvedValueOnce({ rows: [{}], rowCount: 1 });
  // The live state is not a verified snapshot here, so the check cannot vouch for it.
  query.mockResolvedValueOnce({ rows: [{ outcome: "state", hash: "x", body: "{}" }], rowCount: 1 });
  const answer = await post(BODY);
  expect(answer.status).toBe(503);
  expect(actor.mock.calls).toEqual([[TEACHER]]);
  expect(query.mock.calls).toEqual([
    [ADD_PLACE, [DOCUMENT, THREAD, JSON.stringify(ANCHOR)]],
    [LIVE, [DOCUMENT]],
  ]);
});

it("adds the place on the work a label names", async () => {
  query.mockResolvedValueOnce({ rows: [{}], rowCount: 1 });
  query.mockResolvedValueOnce({ rows: [{ outcome: "state", hash: "x", body: "{}" }], rowCount: 1 });
  const answer = await post({ ...BODY, documentId: LABEL });
  expect(answer.status).toBe(503);
  expect(await answer.text()).not.toContain(DOCUMENT);
  expect(query.mock.calls).toEqual([
    [ADD_PLACE, [DOCUMENT, THREAD, JSON.stringify(ANCHOR)]],
    [LIVE, [DOCUMENT]],
  ]);
});

it("a work without text is a conflict, thrown so the place is rolled back", async () => {
  query.mockResolvedValueOnce({ rows: [{}], rowCount: 1 });
  query.mockResolvedValueOnce({ rows: [{ outcome: "empty" }], rowCount: 1 });
  let thrown: unknown;
  const watching: WithActor = async (token, run) => {
    try {
      return await withActor(token, run);
    } catch (error) {
      thrown = error;
      throw error;
    }
  };
  await server.close();
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [createCommentPlaceRouteFor({ withActor: withRefs(watching) })],
  });
  const answer = await post(BODY);
  expect(answer.status).toBe(409);
  expect(((await answer.json()) as { code: string }).code).toBe("conflict");
  expect(thrown).toMatchObject({ code: "ZD409" });
});

it("hints that do not span the quote are 422 after the relation, and thrown", async () => {
  query.mockResolvedValueOnce({ rows: [{}], rowCount: 1 });
  const answer = await post({ ...BODY, anchor: { ...ANCHOR, endHint: 6 } });
  expect(answer.status).toBe(422);
  expect(query.mock.calls.map(([sql]) => sql)).toEqual([ADD_PLACE]);
});

it.each([
  [{ ...BODY, anchor: { ...ANCHOR, extra: 1 } }, "a seventh anchor field"],
  [{ ...BODY, anchor: { ...ANCHOR, quote: "" } }, "an empty quote"],
  [{ ...BODY, anchor: { ...ANCHOR, nodeId: "nije-uuid" } }, "a node id that is not one"],
  [{ ...BODY, anchor: null }, "no anchor"],
  [{ ...BODY, threadId: "nije-uuid" }, "a malformed thread id"],
  [{ anchor: ANCHOR, threadId: THREAD }, "no document"],
  [{ ...BODY, body: "Izmišljeni tekst." }, "a key of another route"],
  [{ ...BODY, anchor: { ...ANCHOR, startHint: -1 } }, "a negative hint"],
] as [unknown, string][])("%j is 422 and never reaches the database (%s)", async (body) => {
  const answer = await post(body);
  expect(answer.status).toBe(422);
  expect(((await answer.json()) as { code: string }).code).toBe("invalid_input");
  expect(query).not.toHaveBeenCalled();
});

it("needs a session cookie (401), JSON (415) and a body that parses (400)", async () => {
  expect((await post(BODY, { cookie: "" })).status).toBe(401);
  expect((await post(BODY, { "content-type": "text/plain" })).status).toBe(415);
  expect((await post('{"threadId":')).status).toBe(400);
  expect(actor).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD403", 403, "forbidden"],
  ["ZD404", 404, "not_found"],
  ["ZD409", 409, "conflict"],
  ["ZD422", 422, "invalid_input"],
  ["57014", 503, "unavailable"],
])("a database refusal %s is %i %s, and the text is not read", async (code, status, word) => {
  query.mockRejectedValueOnce(refusal(code));
  const answer = await post(BODY);
  expect(answer.status).toBe(status);
  expect(((await answer.json()) as { code: string }).code).toBe(word);
  expect(query).toHaveBeenCalledTimes(1);
});
