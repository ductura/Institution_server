// GET and POST /api/v1/institution/legal-addendum, GET
// /api/v1/institution/legal-addendum/proposals and POST
// /api/v1/institution/legal-addendum/{id}/decision (ARH-D3) on a real server
// with the real pipeline (origin layer, JSON reader), over fake ports: the
// vectors of the contract, the institution and actor taken from the session
// (never the request), the decider's kind and its trail action, the 404 of a
// malformed id only after the decider, and 503 for an answer outside the
// contract. The framing vectors belong to the shared layers and are covered by
// their own tests. All values and texts are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type {
  InstitutionAddendumStore,
  InstitutionAdminAnswer,
  OperatorSessionState,
} from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  type OperatorTrail,
  type Running,
  startServer,
} from "../index.ts";

import { createInstitutionLegalAddendumRoutes } from "./index.ts";

type Vector = {
  name: string;
  code?: string;
  request: {
    params?: { id: string };
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
    rawBody?: string;
  };
  response: { status: number; body: Record<string, unknown> };
};
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const READ = vectorsOf("institution.legal-addendum.get");
const PROPOSE = vectorsOf("institution.legal-addendum.post");
const OPEN = vectorsOf("institution.legal-addendum-proposals.get");
const DECIDE = vectorsOf("institution.legal-addendum-decision.post");
const ORIGIN = "https://ductura.example.invalid";
const BASE = "/api/v1/institution/legal-addendum";
const INSTITUTION = "00000000-0000-4000-8000-00000000d3a1";
const ADMIN = "00000000-0000-4000-8000-00000000d3a2";
const DECIDER = "00000000-0000-4000-8000-00000000d3a3";
const lowLevel = (v: Vector) => v.request.headers?.["content-length"] !== undefined;
const framed = (v: Vector) =>
  ["unsupported-media-type", "origin-missing", "origin-mismatch", "cross-site"].includes(v.name);
const testable = (vs: Vector[]) =>
  vs.filter((v) => !framed(v) && !lowLevel(v)).map((v) => [v.name, v] as const);

const REFUSALS: ReadonlyMap<string, string> = new Map([
  ["not_found", "not_found"],
  ["conflict", "conflict"],
  ["invalid_input", "invalid"],
]);
const refusalFor = (v: Vector): string => REFUSALS.get(v.code ?? "") ?? "unavailable";

let running: Running | undefined;
const calls: unknown[][] = [];
let admin: () => Promise<InstitutionAdminAnswer>;
let appAdmin: () => Promise<{ ok: true } | { ok: false; reason: string }>;
let caller: () => Promise<{ userId: string | null }>;
let operator: () => Promise<OperatorSessionState>;
let store: {
  read: () => Promise<unknown>;
  propose: () => Promise<unknown>;
  openProposals: () => Promise<unknown>;
  decide: () => Promise<unknown>;
};
const reset = () => {
  admin = async () => ({ status: "ok", userId: ADMIN, institutionId: INSTITUTION });
  appAdmin = async () => ({ ok: false, reason: "forbidden" });
  operator = async () => "confirmed";
  caller = async () => ({ userId: DECIDER });
  store = {
    read: async () => ({ status: "unavailable" }),
    propose: async () => ({ status: "unavailable" }),
    openProposals: async () => ({ status: "unavailable" }),
    decide: async () => ({ status: "unavailable" }),
  };
};
reset();

const TRAIL: OperatorTrail = async (_token, _response, who, run) => {
  calls.push(["trail", who]);
  return { ran: await run() };
};

async function start(trail: OperatorTrail = TRAIL): Promise<string> {
  const fake = {
    read: (...args: unknown[]) => (calls.push(["read", ...args]), store.read()),
    propose: (...args: unknown[]) => (calls.push(["propose", ...args]), store.propose()),
    openProposals: (...args: unknown[]) => (
      calls.push(["openProposals", ...args]),
      store.openProposals()
    ),
    decide: (...args: unknown[]) => (calls.push(["decide", ...args]), store.decide()),
  } as unknown as InstitutionAddendumStore;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createInstitutionLegalAddendumRoutes({
      admins: () => admin(),
      store: fake,
      appAdmin: (() => appAdmin()) as never,
      operatorSession: () => operator(),
      actors: { currentActor: () => caller() } as never,
      trail,
      recordActivity: async () => undefined,
      timeoutMs: 300,
    }),
  });
  return `http://127.0.0.1:${running.port}${BASE}`;
}

afterEach(async () => {
  calls.length = 0;
  reset();
  await running?.close();
  running = undefined;
});

async function expectAnswer(got: Response, v: Vector) {
  expect(got.status).toBe(v.response.status);
  const body = (await got.json()) as Record<string, unknown>;
  if (v.response.status < 300) expect(body).toEqual(v.response.body);
  else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
}

const post = (url: string, v: Vector) =>
  fetch(url, {
    method: "POST",
    headers: v.request.headers ?? {},
    body: v.request.rawBody ?? JSON.stringify(v.request.body),
  });

const framedNeverReach = (vs: Vector[], path: (base: string, v: Vector) => string) =>
  it.each(vs.filter(framed).map((v) => [v.name, v] as const))(
    "framing vector %s never reaches the port",
    async (_name, v) => {
      const got = await post(path(await start(), v), v);
      expect(got.status).toBeGreaterThanOrEqual(400);
      expect(got.status).toBeLessThan(500);
      expect(calls).toEqual([]);
    },
  );

describe("institution.legal-addendum.get", () => {
  it.each(READ.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    if (v.code === "forbidden") admin = async () => ({ status: "forbidden" });
    if (v.code === "unauthorized") admin = async () => ({ status: "unauthenticated" });
    store.read = async () =>
      v.response.status === 200
        ? { status: "ok", ...v.response.body }
        : Promise.reject(new Error("izmisljena greska"));
    const got = await fetch(await start(), { headers: v.request.headers ?? {} });
    await expectAnswer(got, v);
  });

  it("reads the institution of the session, never another", async () => {
    store.read = async () => ({ status: "ok", ...READ[0]!.response.body });
    await fetch(await start(), { headers: READ[0]!.request.headers! });
    expect(calls).toEqual([["read", INSTITUTION]]);
  });

  it("an answer outside the contract is 503", async () => {
    store.read = async () => ({ status: "ok", current: { hr: null, en: null }, versions: [{}] });
    const got = await fetch(await start(), { headers: READ[0]!.request.headers! });
    expect(got.status).toBe(503);
  });
});

describe("institution.legal-addendum.post", () => {
  it.each(testable(PROPOSE))("vector %s", async (_name, v) => {
    if (v.code === "forbidden") admin = async () => ({ status: "forbidden" });
    store.propose = async () =>
      v.response.status === 201
        ? { status: "ok", ...v.response.body }
        : v.code === "unavailable"
          ? Promise.reject(new Error("izmisljena greska"))
          : { status: refusalFor(v) };
    await expectAnswer(await post(await start(), v), v);
  });

  framedNeverReach(PROPOSE, (base) => base);

  it("proposes for the session's institution and administrator", async () => {
    const v = PROPOSE[0]!;
    store.propose = async () => ({ status: "ok", ...v.response.body });
    await post(await start(), v);
    expect(calls).toEqual([["propose", INSTITUTION, ADMIN, v.request.body]]);
  });
});

describe("institution.legal-addendum-proposals.get", () => {
  const headers = OPEN[0]!.request.headers!;
  const read = async (extra: Record<string, string> = {}) =>
    fetch(`${await start()}/proposals`, { headers: { ...headers, ...extra } });
  const open = () => {
    store.openProposals = async () => ({ status: "ok", ...OPEN[0]!.response.body });
  };

  it.each(OPEN.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    if (v.code === "forbidden") operator = async () => "not_listed";
    if (v.code === "unauthorized") operator = async () => "unauthenticated";
    store.openProposals = async () =>
      v.response.status === 200
        ? { status: "ok", ...v.response.body }
        : Promise.reject(new Error("izmisljena greska"));
    const got = await fetch(`${await start()}/proposals`, { headers: v.request.headers ?? {} });
    await expectAnswer(got, v);
  });

  it("an application administrator reads them without an operator session", async () => {
    appAdmin = async () => ({ ok: true });
    operator = async () => "not_listed";
    open();
    const got = await read();
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(await got.json()).toEqual(OPEN[0]!.response.body);
    expect(calls).toEqual([["openProposals", DECIDER]]);
  });

  it("marks the caller's own proposal, which they may not decide, and names no one", async () => {
    open();
    const { proposals } = (await (await read()).json()) as { proposals: object[] };
    expect(proposals).toMatchObject([
      { id: "41", ownProposal: false },
      { id: "42", ownProposal: true },
    ]);
    expect(JSON.stringify(proposals)).not.toMatch(/proposedBy|userId/u);
    expect(calls).toEqual([["openProposals", DECIDER]]);
  });

  it("a session that ends before the caller is known is 401 and nothing is read", async () => {
    caller = async () => ({ userId: null });
    open();
    expect((await read()).status).toBe(401);
    expect(calls).toEqual([]);
  });

  // The fake admin port says "ok": administering an institution opens nothing here.
  it.each(["not_listed", "unconfirmed"] as const)(
    "an institution's administrator whose operator session is %s is 403 and nothing is read",
    async (state) => {
      operator = async () => state as OperatorSessionState;
      open();
      expect((await read()).status).toBe(403);
      expect(calls).toEqual([]);
    },
  );

  it("a dead session is 401 before anything is read", async () => {
    appAdmin = async () => ({ ok: false, reason: "unauthenticated" });
    open();
    expect((await read()).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("a request from another site is 403 and nothing is read", async () => {
    open();
    expect((await read({ "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("an unreadable operator session is 503 and nothing is read", async () => {
    operator = async () => "unavailable";
    open();
    expect((await read()).status).toBe(503);
    expect(calls).toEqual([]);
  });

  it("an answer outside the contract is 503", async () => {
    store.openProposals = async () => ({ status: "ok", proposals: [{ id: "1" }] });
    expect((await read()).status).toBe(503);
  });
});

describe("institution.legal-addendum-decision.post", () => {
  it.each(testable(DECIDE))("vector %s", async (_name, v) => {
    if (v.code === "forbidden") operator = async () => "not_listed";
    if (v.code === "unauthorized") operator = async () => "unauthenticated";
    store.decide = async () =>
      v.response.status === 200
        ? {
            status: "ok",
            id: v.response.body.id,
            decision: v.response.body.status,
            inForceAt: v.response.body.inForceAt,
          }
        : v.code === "unavailable"
          ? Promise.reject(new Error("izmisljena greska"))
          : { status: refusalFor(v) };
    await expectAnswer(await post(`${await start()}/${v.request.params!.id}/decision`, v), v);
  });

  framedNeverReach(DECIDE, (base, v) => `${base}/${v.request.params?.id ?? "3"}/decision`);

  const approved = DECIDE[0]!;
  const ok = async () => ({
    status: "ok",
    id: "3",
    decision: "approved",
    inForceAt: approved.response.body.inForceAt,
  });

  it("an operator decides as operator, with its own trail action", async () => {
    store.decide = ok;
    await post(`${await start()}/3/decision`, approved);
    expect(calls).toEqual([
      ["trail", { accountKind: "operator", action: "decide_institution_addendum" }],
      ["decide", "3", DECIDER, "operator", true],
    ]);
  });

  it("the application administrator decides as app_admin", async () => {
    appAdmin = async () => ({ ok: true });
    store.decide = ok;
    await post(`${await start()}/3/decision`, approved);
    expect(calls).toEqual([
      ["trail", { accountKind: "app_admin", action: "edit_institution_legal_addendum" }],
      ["decide", "3", DECIDER, "app_admin", true],
    ]);
  });

  it.each(["app_admin", "operator"] as const)(
    "whoever proposed it may not decide it as %s either: 403",
    async (kind) => {
      if (kind === "app_admin") appAdmin = async () => ({ ok: true });
      store.decide = async () => ({ status: "own_proposal" });
      const got = await post(`${await start()}/3/decision`, approved);
      expect(got.status).toBe(403);
      expect(await got.json()).toMatchObject({ code: "forbidden" });
    },
  );

  it("a caller who may not decide is 403 even for a malformed id, and nothing runs", async () => {
    operator = async () => "unconfirmed";
    const got = await post(`${await start()}/abc/decision`, approved);
    expect(got.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("a trail that cannot record is 503 and nothing is decided", async () => {
    const refusing: OperatorTrail = async () => ({ refused: 503 });
    const got = await post(`${await start(refusing)}/3/decision`, approved);
    expect(got.status).toBe(503);
    expect(calls).toEqual([]);
  });
});
