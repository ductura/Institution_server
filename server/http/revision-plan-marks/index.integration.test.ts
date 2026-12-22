// SRV-PLAN-DORADE: the HTTP edge of work.marked-revision-plans.post,
// work.revision-plan-marks.get and work.revision-plan-review.post. The
// database is a stand-in here; who may confirm, read and ask for a review, the
// request rules and the round are proven against PostgreSQL in
// db/main/tests/364-collaboration-revision-plan-marks.sql and in
// revision-plan-marks.pg.integration.test.ts. Every id and text is invented.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createRevisionPlanMarksRoutes, isMessage, requestsDistinct } from "./index.ts";

type Vector = {
  name: string;
  request: { params?: Record<string, string>; body?: Record<string, unknown> };
  response: { status: number; body?: Record<string, unknown> };
};
const load = (id: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const vector = (id: string, name: string) => load(id).find((entry) => entry.name === name)!;

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "P".repeat(43);
const WORK = "izmisljeni-rad-0001";
const LABEL = "oznaka-rada-0001";
const PLAN = "00000000-0000-4000-8000-00000000e401";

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
    routes: createRevisionPlanMarksRoutes(withRefs(withActor, { [LABEL]: WORK })),
  });
});
afterEach(() => server.close());

function call(
  path: string,
  body?: unknown,
  { token = TOKEN as string | null, type = "application/json" } = {},
) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      origin: ORIGIN,
      ...(token === null ? {} : { cookie: `__Host-ductus_session=${token}` }),
      ...(body === undefined ? {} : { "content-type": type }),
    },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}
const rows = (...values: Record<string, unknown>[]) =>
  query.mockResolvedValueOnce({ rows: values, rowCount: values.length });
const refuse = (code: string) =>
  query.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
const minute = (iso: string) => new Date(iso);

describe("work.marked-revision-plans.post", () => {
  const path = `/api/v1/works/${WORK}/marked-revision-plans`;
  const { request, response } = vector("work.marked-revision-plans.post", "created");
  const answer = response.body as { createdAt: string; items: { id: string }[] };

  it("confirms the plan: the marks of the body go to the function, the answer is the vector", async () => {
    rows(
      ...answer.items.map((item, at) => ({
        planId: PLAN,
        planAt: minute(answer.createdAt),
        itemId: item.id,
        position: at + 1,
      })),
    );
    const result = await call(path, request.body);
    expect(result.status).toBe(201);
    expect(await result.json()).toEqual(response.body);
    // The first transaction is the plan's; the session activity follows on its own.
    expect(actor.mock.calls[0]).toEqual([TOKEN]);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toContain("collaboration.create_marked_revision_plan($1, $2::bigint, $3::jsonb)");
    const items = (request.body as { items: Record<string, unknown>[] }).items;
    expect(params).toEqual([
      WORK,
      3,
      JSON.stringify(
        items.map((item) => ({
          text: item.text,
          nodeId: item.nodeId ?? null,
          requestId: item.requestId ?? null,
          label: item.label,
          priority: item.priority,
        })),
      ),
    ]);
  });

  it("confirms the plan on the work a label names", async () => {
    rows(
      ...answer.items.map((item, at) => ({
        planId: PLAN,
        planAt: minute(answer.createdAt),
        itemId: item.id,
        position: at + 1,
      })),
    );
    const result = await call(`/api/v1/works/${LABEL}/marked-revision-plans`, request.body);
    expect(result.status).toBe(201);
    expect(await result.text()).not.toContain(WORK);
    expect(query.mock.calls[0]![1]![0]).toBe(WORK);
  });

  it.each([
    ["a label outside the set", { label: "style" }],
    ["a priority outside the set", { priority: "urgent" }],
    ["a missing label", { label: undefined }],
    ["an uppercase request id", { requestId: "00000000-0000-4000-8000-00000000E501" }],
    ["a text with a bidirectional control", { text: "Navedite\u202eizvor." }],
    ["a text that is not NFC", { text: "Izvor e\u0301." }],
  ])("refuses %s before the database (422)", async (_name, change) => {
    const item = { text: "Navedite izvor.", label: "sources", priority: "required", ...change };
    const result = await call(path, { revision: 1, items: [item] });
    expect(result.status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });

  it("refuses the same request twice in one plan before the database (422)", async () => {
    const { request: twice } = vector(
      "work.marked-revision-plans.post",
      "invalid-input-request-twice",
    );
    const result = await call(path, twice.body);
    expect(result.status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ["ZD403", 404],
    ["ZD422", 422],
    ["ZD401", 401],
  ])("maps the database's %s to %i", async (code, status) => {
    refuse(code);
    expect((await call(path, request.body)).status).toBe(status);
  });

  it("answers 503 for a row that is not what the function returns, and for a throw", async () => {
    rows({ planId: PLAN, planAt: minute(answer.createdAt), itemId: "nije-uuid", position: 1 });
    expect((await call(path, request.body)).status).toBe(503);
    query.mockRejectedValueOnce(new Error("connection lost"));
    expect((await call(path, request.body)).status).toBe(503);
  });

  it("answers 401 without a session and 404 for a work id that is no work id, before the database", async () => {
    expect((await call(path, request.body, { token: null })).status).toBe(401);
    expect((await call(`/api/v1/works/%20rad%20/marked-revision-plans`, request.body)).status).toBe(
      404,
    );
    expect(query).not.toHaveBeenCalled();
  });
});

describe("work.revision-plan-marks.get", () => {
  const path = `/api/v1/works/${WORK}/revision-plan-marks`;

  it("reads the marks and the reviews in one transaction: the vector's answer", async () => {
    const { response } = vector("work.revision-plan-marks.get", "listed");
    const body = response.body as {
      marks: Record<string, unknown>[];
      reviews: { planId: string; round: number; requestedAt: string }[];
    };
    rows(...body.marks);
    rows(
      ...body.reviews.map((r) => ({
        planId: r.planId,
        round: r.round,
        reviewAt: minute(r.requestedAt),
      })),
    );
    const result = await call(path);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual(response.body);
    expect(actor.mock.calls).toEqual([[TOKEN]]);
    expect(query.mock.calls.map(([sql]) => /collaboration\.(\w+)/.exec(String(sql))![1])).toEqual([
      "list_revision_plan_marks",
      "list_revision_plan_reviews",
    ]);
  });

  it("answers 503 for a mark with a label outside the set, 404 for no relation", async () => {
    rows({ planId: PLAN, itemId: PLAN, requestId: null, label: "style", priority: "required" });
    rows();
    expect((await call(path)).status).toBe(503);
    refuse("ZD403");
    expect((await call(path)).status).toBe(404);
  });
});

describe("work.revision-plan-review.post", () => {
  const path = `/api/v1/works/${WORK}/revision-plans/${PLAN}/review`;

  it("asks for the review: the plan and the message to the function, the round as answered", async () => {
    const { request, response } = vector("work.revision-plan-review.post", "requested");
    rows({ round: 2, reviewAt: minute((response.body as { requestedAt: string }).requestedAt) });
    const result = await call(path, request.body);
    expect(result.status).toBe(201);
    expect(await result.json()).toEqual(response.body);
    expect(query.mock.calls[0]).toEqual([
      expect.stringContaining("collaboration.request_revision_plan_review($1, $2::uuid, $3)"),
      [WORK, PLAN, request.body!.message],
    ]);
  });

  it("passes a null message as null", async () => {
    rows({ round: 1, reviewAt: minute("2026-12-14T08:30:00.000Z") });
    expect((await call(path, { message: null })).status).toBe(201);
    expect(query.mock.calls[0]![1]).toEqual([WORK, PLAN, null]);
  });

  it.each([
    ["ZD409", 409],
    ["ZD403", 404],
    ["ZD422", 422],
  ])("maps the database's %s to %i", async (code, status) => {
    refuse(code);
    expect((await call(path, { message: null })).status).toBe(status);
  });

  it("refuses a blank or control message and a plan id that is no id before the database", async () => {
    expect((await call(path, { message: "   " })).status).toBe(422);
    expect((await call(path, { message: "a\u0007b" })).status).toBe(422);
    expect(
      (await call(`/api/v1/works/${WORK}/revision-plans/nije-uuid/review`, { message: null }))
        .status,
    ).toBe(404);
    expect(query).not.toHaveBeenCalled();
  });

  it("answers 503 for a round outside the contract", async () => {
    rows({ round: 0, reviewAt: minute("2026-12-14T08:30:00.000Z") });
    expect((await call(path, { message: null })).status).toBe(503);
  });
});

describe("the pure checks", () => {
  it("isMessage: null or a clean text with a visible character", () => {
    expect(isMessage(null)).toBe(true);
    expect(isMessage("Dodala sam izvore.")).toBe(true);
    expect(isMessage("\u200b")).toBe(false);
    expect(isMessage(5)).toBe(false);
  });
  it("requestsDistinct: a request at most once, items without one any number of times", () => {
    const item = (requestId?: string | null) =>
      ({
        text: "T",
        label: "content",
        priority: "required",
        ...(requestId === undefined ? {} : { requestId }),
      }) as const;
    expect(requestsDistinct([item(null), item(null), item()])).toBe(true);
    expect(requestsDistinct([item(PLAN), item(PLAN)])).toBe(false);
  });
});

/** The key as a client may write it; the database gets it in lowercase. */
const REQUEST_KEY = "6A5B4C3D-2E1F-4A0B-9C8D-7E6F5A4B3C99";
const STORED_KEY = REQUEST_KEY.toLowerCase();

describe("work.marked-revision-plans.post with a request key (ARH-S9b)", () => {
  const path = `/api/v1/works/${WORK}/marked-revision-plans`;
  const { request, response } = vector("work.marked-revision-plans.post", "created");
  const answer = response.body as { createdAt: string; items: { id: string }[] };
  const keyed = { ...request.body, requestKey: REQUEST_KEY };

  it("goes to the function that answers a repeat, with the same items", async () => {
    rows(
      ...answer.items.map((item, at) => ({
        planId: PLAN,
        planAt: minute(answer.createdAt),
        itemId: item.id,
        position: at + 1,
      })),
    );
    const result = await call(path, keyed);
    expect(result.status).toBe(201);
    expect(await result.json()).toEqual(response.body);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toContain(
      "collaboration.create_marked_revision_plan_with_key($1, $2::uuid, $3::bigint, $4::jsonb)",
    );
    expect(params!.slice(0, 3)).toEqual([WORK, STORED_KEY, 3]);
    const items = (request.body as { items: Record<string, unknown>[] }).items;
    expect(JSON.parse(params![3] as string)).toEqual(
      items.map((item) => ({ nodeId: null, requestId: null, ...item })),
    );
  });

  it("other content under the key is 422, as is a bad key, unread", async () => {
    refuse("ZD409");
    const result = await call(path, keyed);
    expect(result.status).toBe(422);
    expect(((await result.json()) as { code: string }).code).toBe("invalid_input");
    query.mockReset();
    expect((await call(path, { ...keyed, requestKey: "nije-uuid" })).status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });
});
