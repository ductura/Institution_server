// ED-OGL-18-MJESTO-SRV: the edge of POST /api/v1/placed-comments over a
// stand-in transaction: what reaches the database, in which order, what does
// not, and that a refused node throws, so the thread is rolled back.
import { createHash } from "node:crypto";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { CREATE_PLACED, createPlacedCommentRouteFor, GUARD_SHOWN, nodeQuote } from "./placed.ts";

const ORIGIN = "https://ductura.example.invalid";
const TEACHER = "B".repeat(43);
const THREAD = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c01";
const DOCUMENT = "izmisljeni-rad-0001";
const LABEL = "oznaka-rada-0001";
const NODE = "7b1c2d3e-4f50-4a61-8b72-9c8d0e1f2a3b";
const OTHER = "7b1c2d3e-4f50-4a61-8b72-9c8d0e1f2a3c";
const TEXT = "Izmišljeni odlomak rada.";
const SNAPSHOT = `{"nodes":[{"children":[{"marks":[],"text":"${TEXT}","type":"text"}],"id":"${NODE}","type":"paragraph"}],"schemaVersion":1}`;
const HASH = createHash("sha256").update(SNAPSHOT).digest("hex");
const PLACE = { type: "node", nodeId: NODE, quote: TEXT };
const TITLE = { type: "title", quote: "Izmišljeni naslov" };
const BODY = { body: "Izmišljeni komentar.", documentId: DOCUMENT, place: PLACE, revision: 2 };
const LIVE =
  "SELECT outcome, content_hash AS hash, body FROM collaboration.read_live_state($1, NULL)";

const query = vi.fn<ActorTransaction["query"]>();
const actor = vi.fn<(token: string | null | undefined) => void>();
/** What the transaction threw: the real withActor rolls back exactly then. */
let thrown: unknown;
const withActor: WithActor = async (token, run) => {
  actor(token);
  try {
    return await run({ query: query as ActorTransaction["query"] });
  } catch (error) {
    thrown = error;
    throw error;
  }
};
let server: Running;

beforeEach(async () => {
  query.mockReset();
  actor.mockReset();
  thrown = undefined;
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [
      createPlacedCommentRouteFor({ withActor: withRefs(withActor, { [LABEL]: DOCUMENT }) }),
    ],
  });
});
afterEach(() => server.close());

function post(body: unknown, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${server.port}/api/v1/placed-comments`, {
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
const row = (value: Record<string, unknown>) =>
  query.mockResolvedValueOnce({ rows: [value], rowCount: 1 });
const live = (outcome = "state") => row({ outcome, hash: HASH, body: SNAPSHOT });
const codeOf = async (answer: Response) => ((await answer.json()) as { code: string }).code;

it("writes the thread first, then checks the node against the text", async () => {
  row({ id: THREAD });
  live();
  const answer = await post({ ...BODY, kind: "must" });
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ id: THREAD });
  expect(actor.mock.calls).toEqual([[TEACHER]]);
  expect(query.mock.calls).toEqual([
    [CREATE_PLACED, [DOCUMENT, BODY.body, JSON.stringify(PLACE), 2, "must"]],
    [LIVE, [DOCUMENT]],
  ]);
});

it("places a comment on the work a label names", async () => {
  row({ id: THREAD });
  live();
  const answer = await post({ ...BODY, documentId: LABEL, kind: "must" });
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ id: THREAD });
  expect(query.mock.calls).toEqual([
    [CREATE_PLACED, [DOCUMENT, BODY.body, JSON.stringify(PLACE), 2, "must"]],
    [LIVE, [DOCUMENT]],
  ]);
});

it("the title is the database's to check; the text is not read", async () => {
  row({ id: THREAD });
  const answer = await post({ ...BODY, place: TITLE });
  expect(answer.status).toBe(200);
  expect(query.mock.calls).toEqual([
    [CREATE_PLACED, [DOCUMENT, BODY.body, JSON.stringify(TITLE), 2, null]],
  ]);
});

it.each([
  ["a quote that is not the whole node", { ...PLACE, quote: "Izmišljeni" }, "state"],
  ["a node that is not in the text", { ...PLACE, nodeId: OTHER }, "state"],
  ["a submitted text that reads otherwise", { ...PLACE, quote: "Staro." }, "submitted"],
])("%s is 409, thrown", async (_name, place, outcome) => {
  row({ id: THREAD });
  live(outcome);
  const answer = await post({ ...BODY, place });
  expect(answer.status).toBe(409);
  expect(await codeOf(answer)).toBe("conflict");
  expect(thrown).toMatchObject({ code: "ZD409" });
});

it("a work without text is 409 and a text that cannot be vouched for 503, both thrown", async () => {
  row({ id: THREAD });
  row({ outcome: "empty" });
  expect((await post(BODY)).status).toBe(409);
  expect(thrown).toMatchObject({ code: "ZD409" });
  thrown = undefined;
  row({ id: THREAD });
  row({ outcome: "state", hash: "0".repeat(64), body: SNAPSHOT });
  expect((await post(BODY)).status).toBe(503);
  expect(thrown).toBeInstanceOf(Error);
});

it("with a display proof the shown pair is locked first and must be the text read", async () => {
  row({ matched: true });
  row({ id: THREAD });
  live();
  const shown = { "ductus-shown-state": `live:${HASH}` };
  expect((await post(BODY, shown)).status).toBe(200);
  expect(query.mock.calls.map(([sql]) => sql)).toEqual([GUARD_SHOWN, CREATE_PLACED, LIVE]);
  expect(query.mock.calls[0]![1]).toEqual([DOCUMENT, 2, false, HASH]);

  query.mockReset();
  row({ matched: true });
  row({ id: THREAD });
  live();
  expect((await post(BODY, { "ductus-shown-state": `live:${"1".repeat(64)}` })).status).toBe(409);

  query.mockReset();
  row({ matched: null });
  expect((await post(BODY, shown)).status).toBe(503);
  expect(query).toHaveBeenCalledTimes(1);
});

it.each([
  ["a malformed display proof", BODY, { "ductus-shown-state": "live:x" }],
  ["no revision", { ...BODY, revision: undefined }, {}],
  ["revision 0", { ...BODY, revision: 0 }, {}],
  ["an unknown kind", { ...BODY, kind: "pitanje" }, {}],
  ["a key of another route", { ...BODY, anchor: null }, {}],
  ["no place", { ...BODY, place: null }, {}],
  ["the whole work, which is create with a null anchor", { ...BODY, place: { type: "work" } }, {}],
  ["an empty title", { ...BODY, place: { type: "title", quote: "" } }, {}],
  ["a title with a node", { ...BODY, place: { ...TITLE, nodeId: NODE } }, {}],
  ["a node id that is not one", { ...BODY, place: { ...PLACE, nodeId: "nije-uuid" } }, {}],
  ["501 characters", { ...BODY, place: { ...PLACE, quote: "č".repeat(501) } }, {}],
  ["a NUL in the quote", { ...BODY, place: { ...PLACE, quote: "a\u0000b" } }, {}],
  ["a bidi control in the quote", { ...BODY, place: { ...PLACE, quote: "a\u202eb" } }, {}],
  ["a body that is not NFC", { ...BODY, body: "c\u030c" }, {}],
  ["a control character in the body", { ...BODY, body: "a\u0007b" }, {}],
  ["a blank body", { ...BODY, body: "  " }, {}],
] as [string, unknown, Record<string, string>][])(
  "%s is 422 and never reaches the database",
  async (_name, body, headers) => {
    const answer = await post(body, headers);
    expect(answer.status).toBe(422);
    expect(await codeOf(answer)).toBe("invalid_input");
    expect(actor).not.toHaveBeenCalled();
  },
);

it("needs a session cookie (401), JSON (415) and a body that parses (400)", async () => {
  expect((await post(BODY, { cookie: "" })).status).toBe(401);
  expect((await post(BODY, { "content-type": "text/plain" })).status).toBe(415);
  expect((await post('{"body":')).status).toBe(400);
  expect(actor).not.toHaveBeenCalled();
});

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD403", 403, "forbidden"],
  ["ZD409", 409, "conflict"],
  ["ZD422", 422, "invalid_input"],
  ["57014", 503, "unavailable"],
])("a database refusal %s is %i %s, and the text is not read", async (code, status, word) => {
  query.mockRejectedValueOnce(Object.assign(new Error("refused"), { code }));
  const answer = await post(BODY);
  expect(answer.status).toBe(status);
  expect(await codeOf(answer)).toBe(word);
  expect(query).toHaveBeenCalledTimes(1);
});

it("quotes every kind of node by one rule", () => {
  const text = (value: string) => ({ type: "text", text: value, marks: [] });
  const id = (n: number) => `7b1c2d3e-4f50-4a61-8b72-9c8d0e1f2a${String(n).padStart(2, "0")}`;
  const figure = { landscape: false, header: false, stripes: false, rows: [["ćelija"]] };
  const document = {
    schemaVersion: 5,
    sources: [],
    nodes: [
      { type: "heading", id: id(1), level: 1, children: [text("Uvod")] },
      {
        type: "paragraph",
        id: id(2),
        children: [text("Prije "), { type: "formula", tex: "x" }, text("poslije")],
      },
      { type: "paragraph", id: id(3), children: [] },
      {
        type: "box",
        id: id(4),
        kind: "note",
        children: [
          { type: "paragraph", id: id(5), children: [text("Prvi")] },
          { type: "paragraph", id: id(6), children: [text("Drugi")] },
        ],
      },
      { type: "formula", id: id(7), tex: "a^2" },
      { type: "table", id: id(8), ...figure, title: "Izmišljena tablica" },
      { type: "image", id: id(9), widthPercent: 50, align: "center", landscape: false },
      { type: "pageBreak", id: id(10) },
      { type: "paragraph", id: id(11), children: [text("😀".repeat(501))] },
      { type: "music", id: id(13), notation: "abc", source: "X:1", caption: "Ljestvica" },
      { type: "music", id: id(14), notation: "abc", source: "X:1\r\nK:C" },
    ],
  } as unknown as Parameters<typeof nodeQuote>[0];
  const quotes = Array.from({ length: 14 }, (_, i) => nodeQuote(document, id(i + 1)));
  expect(quotes).toEqual([
    "Uvod",
    "Prije poslije",
    "",
    "Prvi\nDrugi",
    "Prvi",
    "Drugi",
    "a^2",
    "Izmišljena tablica",
    "",
    undefined,
    "😀".repeat(500),
    undefined,
    "Ljestvica",
    "X:1\nK:C",
  ]);
});

/** The key as a client may write it; the database gets it in lowercase. */
const REQUEST_KEY = "6A5B4C3D-2E1F-4A0B-9C8D-7E6F5A4B3C99";
const STORED_KEY = REQUEST_KEY.toLowerCase();
const TAKE_KEY =
  "SELECT outcome_id AS id FROM collaboration.take_work_request_key($1, $2, $3::uuid, $4::jsonb)";
const RECORD_KEY = "SELECT collaboration.record_work_request_key($1, $2, $3::uuid, $4::uuid)";

const KEYED = { ...BODY, requestKey: REQUEST_KEY };

it("a new key is taken before the thread and its outcome recorded after the check (ARH-S9b)", async () => {
  row({ id: null });
  row({ id: THREAD });
  live();
  row({});
  const answer = await post(KEYED);
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ id: THREAD });
  expect(actor.mock.calls).toEqual([[TEACHER]]);
  const action = "collaboration.placed-comment";
  expect(query.mock.calls).toEqual([
    [TAKE_KEY, [action, DOCUMENT, STORED_KEY, expect.any(String)]],
    [CREATE_PLACED, [DOCUMENT, BODY.body, JSON.stringify(PLACE), 2, null]],
    [LIVE, [DOCUMENT]],
    [RECORD_KEY, [action, DOCUMENT, STORED_KEY, THREAD]],
  ]);
  expect(JSON.parse(query.mock.calls[0]![1]![3] as string)).toEqual(BODY);
});

it("a repeat answers the first thread without writing (ARH-S9b)", async () => {
  row({ id: THREAD });
  const answer = await post(KEYED);
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ id: THREAD });
  expect(query.mock.calls.map(([sql]) => sql)).toEqual([TAKE_KEY]);
});

it("a refused place throws, so the key goes back with the thread (ARH-S9b)", async () => {
  row({ id: null });
  row({ id: THREAD });
  live();
  expect((await post({ ...KEYED, place: { ...PLACE, nodeId: OTHER } })).status).toBe(409);
  expect(thrown).toMatchObject({ code: "ZD409" });
  expect(query).toHaveBeenCalledTimes(3);
});

it("the key with other content is 409, a bad key 422 unread (ARH-S9b)", async () => {
  query.mockRejectedValueOnce(Object.assign(new Error("ZD409"), { code: "ZD409" }));
  const answer = await post(KEYED);
  expect(answer.status).toBe(409);
  expect(await codeOf(answer)).toBe("conflict");
  query.mockReset();
  expect((await post({ ...KEYED, requestKey: "nije-uuid" })).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});
