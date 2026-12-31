// OC-22: the edge of POST /api/v1/comment-criteria over a stand-in transaction:
// what reaches the database and what does not.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createCommentCriterionRouteFor, SET_CRITERION } from "./criterion.ts";

const ORIGIN = "https://ductura.example.invalid";
const TEACHER = "B".repeat(43);
const THREAD = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c01";
const DOCUMENT = "izmisljeni-rad-0001";
const LABEL = "oznaka-rada-0001";
const LINK = { rubricVersion: 3, criterionId: "sources" };
const BODY = { criterion: LINK, documentId: DOCUMENT, threadId: THREAD };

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
      createCommentCriterionRouteFor({ withActor: withRefs(withActor, { [LABEL]: DOCUMENT }) }),
    ],
  });
});
afterEach(() => server.close());

function post(body: unknown, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${server.port}/api/v1/comment-criteria`, {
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

it.each([
  ["links the thread to the criterion", LINK, [3, "sources"]],
  ["removes the link", null, [null, null]],
])("%s with one call of the RPC and answers 204", async (_what, criterion, sent) => {
  query.mockResolvedValueOnce({ rows: [{}], rowCount: 1 });
  const answer = await post({ ...BODY, criterion });
  expect(answer.status).toBe(204);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  expect(await answer.text()).toBe("");
  expect(actor.mock.calls).toEqual([[TEACHER]]);
  expect(query.mock.calls).toEqual([[SET_CRITERION, [DOCUMENT, THREAD, ...sent]]]);
});

it("links the thread on the work a label names", async () => {
  query.mockResolvedValueOnce({ rows: [{}], rowCount: 1 });
  expect((await post({ ...BODY, documentId: LABEL })).status).toBe(204);
  expect(query.mock.calls).toEqual([[SET_CRITERION, [DOCUMENT, THREAD, 3, "sources"]]]);
});

it.each([
  [{ documentId: DOCUMENT, threadId: THREAD }, "no criterion"],
  [{ ...BODY, criterion: { rubricVersion: 3 } }, "a version without an id"],
  [{ ...BODY, criterion: { criterionId: "sources" } }, "an id without a version"],
  [{ ...BODY, criterion: { ...LINK, level: "good" } }, "a level"],
  [{ ...BODY, criterion: { ...LINK, criterionId: "Izvori!" } }, "an id that is not one"],
  [{ ...BODY, criterion: { ...LINK, rubricVersion: -1 } }, "a negative version"],
  [{ ...BODY, points: 4 }, "points"],
  [{ ...BODY, threadId: "nije-uuid" }, "a malformed thread id"],
  [{ criterion: LINK, threadId: THREAD }, "no document"],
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
])("a database refusal %s is %i %s", async (code, status, word) => {
  query.mockRejectedValueOnce(refusal(code));
  const answer = await post(BODY);
  expect(answer.status).toBe(status);
  expect(((await answer.json()) as { code: string }).code).toBe(word);
  expect(query).toHaveBeenCalledTimes(1);
});
