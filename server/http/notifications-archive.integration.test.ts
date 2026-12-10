// The archive, the snooze and the muted kinds of notifications (SRV-OBAV-ARHIVA) on a real server
// with the real pipeline, over a fake port: the success and refusal vectors of the five contracts,
// a body that is not exactly {until} or {kinds} refused before the port, the port never asked for a
// malformed id, and 503 for an answer outside the contract. The framing vectors (origin, size,
// stream) belong to the shared layers and are covered by their own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { createDatabases, createLayers, type Running, startServer } from "./index.ts";
import { createNotificationsArchiveRoutes } from "./notifications-archive.ts";

type Vector = {
  name: string;
  request: {
    params?: Record<string, string>;
    query?: Record<string, string>;
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: string;
  };
  response: { status: number; body?: Record<string, unknown> };
};
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const ORIGIN = "https://ductura.example.invalid";
const FRAMING = new Set([
  "origin-missing",
  "origin-mismatch",
  "cross-site",
  "body-too-large",
  "body-timeout",
  "content-length-invalid",
  "content-length-mismatch",
  "body-stream-error",
]);
const ROUTES = [
  { id: "notifications.archive.post", method: "POST", path: (id = "") => `/${id}/archive` },
  { id: "notifications.restore.post", method: "POST", path: (id = "") => `/${id}/restore` },
  { id: "notifications.snooze.post", method: "POST", path: (id = "") => `/${id}/snooze` },
  { id: "notifications.muted-kinds.get", method: "GET", path: () => "/muted-kinds" },
  { id: "notifications.muted-kinds.put", method: "PUT", path: () => "/muted-kinds" },
  // NF-N-OBAV-SRV: the same pair over every kind.
  { id: "notifications.muted-kinds-all.get", method: "GET", path: () => "/muted-kinds/all" },
  { id: "notifications.muted-kinds-all.put", method: "PUT", path: () => "/muted-kinds/all" },
] as const;
const ID = "00000000-0000-4000-8000-000000002301";
const TOKEN = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const HEADERS = {
  cookie: `__Host-ductus_session=${TOKEN}`,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => "not_found";

async function start(): Promise<string> {
  const record =
    (name: string) =>
    (...args: unknown[]) => (calls.push([name, ...args]), reply());
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createNotificationsArchiveRoutes({
      archive: record("archive"),
      restore: record("restore"),
      snooze: record("snooze"),
      mutedKinds: record("mutedKinds"),
      setMutedKinds: record("setMutedKinds"),
      mutedKindsAll: record("mutedKindsAll"),
      setMutedKindsAll: record("setMutedKindsAll"),
    } as never),
  });
  return `http://127.0.0.1:${running.port}/api/v1/notifications`;
}

afterEach(async () => {
  calls.length = 0;
  reply = async () => "not_found";
  await running?.close();
  running = undefined;
});

/** What the port answers for a vector: a change outcome or the muted kinds. */
function portAnswer(id: string, v: Vector): unknown {
  const status = v.response.status;
  const kinds = id.startsWith("notifications.muted-kinds");
  if (status === 204) return "changed";
  if (status === 200) return { status: "read", ...v.response.body };
  const refusal =
    status === 401
      ? "unauthorized"
      : status === 404
        ? "not_found"
        : status === 422
          ? "invalid_input"
          : undefined;
  if (refusal === undefined) throw new Error("izmišljen kvar baze");
  return kinds ? { status: refusal } : refusal;
}

describe.each(ROUTES.map((r) => [r.id, r] as const))("%s", (id, route) => {
  const vectors = vectorsOf(id).filter((v) => !FRAMING.has(v.name));
  it.each(vectors.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    reply = async () => portAnswer(id, v);
    const base = await start();
    const query = v.request.query ? `?${new URLSearchParams(v.request.query).toString()}` : "";
    const got = await fetch(base + route.path(v.request.params?.id) + query, {
      method: route.method,
      headers: v.request.headers ?? {},
      ...(v.request.rawBody !== undefined || v.request.body !== undefined
        ? { body: v.request.rawBody ?? JSON.stringify(v.request.body) }
        : {}),
    });
    expect(got.status).toBe(v.response.status);
    if (v.response.status === 204) return expect(await got.text()).toBe("");
    const body = (await got.json()) as Record<string, unknown>;
    if (v.response.status < 300) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
  });
});

describe("the archive and the snooze", () => {
  const post = (base: string, path: string, body?: string) =>
    fetch(base + path, { method: "POST", headers: HEADERS, ...(body ? { body } : {}) });

  it("the port gets the token and the id, lower case", async () => {
    reply = async () => "changed";
    const base = await start();
    expect((await post(base, `/${ID.toUpperCase()}/archive`)).status).toBe(204);
    expect((await post(base, `/${ID}/restore`)).status).toBe(204);
    expect(calls).toEqual([
      ["archive", TOKEN, ID],
      ["restore", TOKEN, ID],
    ]);
  });

  it("somebody else's notification is the same 404 as an unknown one", async () => {
    reply = async () => "not_found";
    const base = await start();
    const got = await post(base, `/${ID}/archive`);
    expect(got.status).toBe(404);
    expect(((await got.json()) as { code: string }).code).toBe("not_found");
  });

  it("a malformed id is 404 without the port", async () => {
    const base = await start();
    expect((await post(base, "/nije-uuid/archive")).status).toBe(404);
    expect((await post(base, "/nije-uuid/restore")).status).toBe(404);
    expect((await post(base, "/nije-uuid/snooze", '{"until":"2026-12-04T08:00:00Z"}')).status).toBe(
      404,
    );
    expect(calls).toEqual([]);
  });

  it("the snooze passes the instant on as a time", async () => {
    reply = async () => "changed";
    const base = await start();
    const got = await post(base, `/${ID}/snooze`, '{"until":"2026-12-04T08:00:00+01:00"}');
    expect(got.status).toBe(204);
    expect(calls).toEqual([["snooze", TOKEN, ID, new Date("2026-12-04T07:00:00.000Z")]]);
  });

  it("a time outside the window the database refuses is 422", async () => {
    reply = async () => "invalid_input";
    const base = await start();
    const got = await post(base, `/${ID}/snooze`, '{"until":"2020-01-01T00:00:00Z"}');
    expect(got.status).toBe(422);
  });

  it.each([
    ["a local time", '{"until":"2026-12-04T08:00:00"}'],
    ["a day that does not exist", '{"until":"2027-02-31T08:00:00Z"}'],
    ["a word", '{"until":"sutra"}'],
    ["a number", '{"until":1765000000000}'],
    ["another field", '{"until":"2026-12-04T08:00:00Z","for":"svi"}'],
    ["no value", "{}"],
  ])("a snooze with %s is 422 and the port is not asked", async (_name, body) => {
    const base = await start();
    expect((await post(base, `/${ID}/snooze`, body)).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("a body on archive is refused before the port", async () => {
    const base = await start();
    expect((await post(base, `/${ID}/archive`, "{}")).status).toBe(413);
    expect(calls).toEqual([]);
  });
});

describe("the muted kinds", () => {
  const put = (base: string, body: string) =>
    fetch(`${base}/muted-kinds`, { method: "PUT", headers: HEADERS, body });

  it("the port gets the token and the kinds; the answer is the kept order", async () => {
    reply = async () => ({ status: "read", kinds: ["deadline_reminder", "questionnaire_opened"] });
    const base = await start();
    const got = await put(base, '{"kinds":["questionnaire_opened","deadline_reminder"]}');
    expect(await got.json()).toEqual({ kinds: ["deadline_reminder", "questionnaire_opened"] });
    expect(calls).toEqual([
      ["setMutedKinds", TOKEN, ["questionnaire_opened", "deadline_reminder"]],
    ]);
  });

  it.each([
    ["an unknown kind", '{"kinds":["email_digest"]}'],
    ["a kind named twice", '{"kinds":["comment_posted","comment_posted"]}'],
    ["a text instead of a list", '{"kinds":"comment_posted"}'],
    ["another field", '{"kinds":[],"user":"00000000-0000-4000-8000-000000000001"}'],
    ["no value", "{}"],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    const base = await start();
    expect((await put(base, body)).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("a read from another site is refused without the port", async () => {
    const base = await start();
    const crossSite = await fetch(`${base}/muted-kinds`, {
      headers: { cookie: HEADERS.cookie, "sec-fetch-site": "cross-site" },
    });
    expect(crossSite.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("a query naming another account changes nothing: the port gets only the caller's token", async () => {
    reply = async () => ({ status: "read", kinds: ["comment_posted"] });
    const base = await start();
    const got = await fetch(`${base}/muted-kinds?user=${ID}&kinds=deadline_reminder`, {
      headers: HEADERS,
    });
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({ kinds: ["comment_posted"] });
    expect(calls).toEqual([["mutedKinds", TOKEN]]);
  });

  it.each([
    ["an unknown kind", { status: "read", kinds: ["email_digest"] }],
    ["no kinds", { status: "read" }],
  ])("an answer with %s is 503, never sent", async (_name, answer) => {
    reply = async () => answer;
    const base = await start();
    const got = await fetch(`${base}/muted-kinds`, { headers: HEADERS });
    expect(got.status).toBe(503);
  });
});

// NF-N-OBAV-SRV: the published pair answers only the published kinds; the -all pair every kind.
describe("the muted kinds over every kind", () => {
  it("the -all pair goes to its own port and answers the newer kinds", async () => {
    reply = async () => ({ status: "read", kinds: ["deadline_reminder", "revision_sent"] });
    const base = await start();
    const got = await fetch(`${base}/muted-kinds/all`, { headers: HEADERS });
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({ kinds: ["deadline_reminder", "revision_sent"] });
    const put = await fetch(`${base}/muted-kinds/all`, {
      method: "PUT",
      headers: HEADERS,
      body: JSON.stringify({ kinds: ["revision_sent", "deadline_reminder"] }),
    });
    expect(put.status).toBe(200);
    expect(calls).toEqual([
      ["mutedKindsAll", TOKEN],
      ["setMutedKindsAll", TOKEN, ["revision_sent", "deadline_reminder"]],
    ]);
  });

  it("the published pair refuses a newer kind before the port and never lets one out", async () => {
    reply = async () => ({ status: "read", kinds: ["submission_received"] });
    const base = await start();
    const put = await fetch(`${base}/muted-kinds`, {
      method: "PUT",
      headers: HEADERS,
      body: JSON.stringify({ kinds: ["submission_received"] }),
    });
    expect(put.status).toBe(422);
    expect(calls).toEqual([]);
    // An answer with a newer kind is outside the published contract: 503, never sent.
    expect((await fetch(`${base}/muted-kinds`, { headers: HEADERS })).status).toBe(503);
  });

  it("the -all pair refuses an unknown kind and one named twice before the port", async () => {
    const base = await start();
    for (const kinds of [["email_digest"], ["revision_sent", "revision_sent"]]) {
      const put = await fetch(`${base}/muted-kinds/all`, {
        method: "PUT",
        headers: HEADERS,
        body: JSON.stringify({ kinds }),
      });
      expect(put.status).toBe(422);
    }
    expect(calls).toEqual([]);
  });
});
