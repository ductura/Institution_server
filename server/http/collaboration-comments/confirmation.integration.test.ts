// SRV-ED-KOM-POTVRDA (D47): the edge of POST /api/v1/comment-confirmation/{action}
// over a stand-in transaction: what reaches the database, and what does not.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createCommentConfirmationRouteFor } from "./confirmation.ts";

const ORIGIN = "https://ductura.example.invalid";
const TEACHER = "B".repeat(43);
const THREAD = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c01";
const NOTE = "Izmišljena napomena: izvor još nije naveden.";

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
    routes: [createCommentConfirmationRouteFor({ withActor })],
  });
});
afterEach(() => server.close());

function post(action: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${server.port}/api/v1/comment-confirmation/${action}`, {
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

it("confirms through confirm_comment_thread with the thread id only, and answers 204", async () => {
  query.mockResolvedValueOnce({ rows: [{}], rowCount: 1 });
  const answer = await post("confirm", { threadId: THREAD });
  expect(answer.status).toBe(204);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  expect(await answer.text()).toBe("");
  expect(actor.mock.calls).toEqual([[TEACHER]]);
  expect(query.mock.calls).toEqual([["SELECT collaboration.confirm_comment_thread($1)", [THREAD]]]);
});

it.each([
  ["a note", NOTE],
  ["no note", null],
])(
  "sends back with %s through send_back_comment_thread (thread first, then the note)",
  async (_, note) => {
    query.mockResolvedValueOnce({ rows: [{}], rowCount: 1 });
    const answer = await post("send-back", { note, threadId: THREAD });
    expect(answer.status).toBe(204);
    expect(query.mock.calls).toEqual([
      ["SELECT collaboration.send_back_comment_thread($2, $1)", [note, THREAD]],
    ]);
  },
);

it.each([
  ["confirm", { threadId: THREAD, note: null }, "confirm takes no note"],
  ["send-back", { threadId: THREAD }, "send-back needs its note, also when there is none"],
  ["confirm", { threadId: "nije-uuid" }, "a malformed thread id"],
  ["confirm", {}, "no thread id"],
  ["confirm", { threadId: THREAD, documentId: "izmisljeni-rad" }, "a key of another route"],
  ["send-back", { note: "", threadId: THREAD }, "an empty note"],
  ["send-back", { note: "   ", threadId: THREAD }, "a blank note"],
  ["send-back", { note: "x".repeat(2001), threadId: THREAD }, "a note over 2000"],
  ["send-back", { note: "Napomena ‮ obrnuto", threadId: THREAD }, "a bidi control in the note"],
  ["send-back", { note: "Napomena\u0007", threadId: THREAD }, "a control character in the note"],
  ["send-back", { note: "Café", threadId: THREAD }, "a note that is not NFC"],
  ["send-back", { note: 7, threadId: THREAD }, "a note that is not text"],
] as [string, unknown, string][])(
  "%s with %j is 422 and never reaches the database (%s)",
  async (action, body) => {
    const answer = await post(action, body);
    expect(answer.status).toBe(422);
    expect(((await answer.json()) as { code: string }).code).toBe("invalid_input");
    expect(query).not.toHaveBeenCalled();
  },
);

it("an unknown action is 404 before the session and the body", async () => {
  const answer = await post("resolve", { threadId: THREAD }, { cookie: "" });
  expect(answer.status).toBe(404);
  expect(actor).not.toHaveBeenCalled();
});

it("needs a session cookie (401), JSON (415) and a body that parses (400)", async () => {
  expect((await post("confirm", { threadId: THREAD }, { cookie: "" })).status).toBe(401);
  expect(
    (await post("confirm", { threadId: THREAD }, { "content-type": "text/plain" })).status,
  ).toBe(415);
  expect((await post("confirm", '{"threadId":')).status).toBe(400);
  expect(query).not.toHaveBeenCalled();
});

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD403", 403, "forbidden"],
  ["ZD404", 404, "not_found"],
  ["ZD409", 409, "conflict"],
  ["ZD422", 422, "invalid_input"],
  ["57014", 503, "unavailable"],
])("a database refusal %s is %i %s", async (code, status, word) => {
  query.mockRejectedValueOnce(refusal(code));
  const answer = await post("confirm", { threadId: THREAD });
  expect(answer.status).toBe(status);
  expect(((await answer.json()) as { code: string }).code).toBe(word);
});
