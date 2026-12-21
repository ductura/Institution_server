// GET and POST /api/v1/institution/legal-addendum, GET
// /api/v1/institution/legal-addendum/proposals and POST
// /api/v1/institution/legal-addendum/{id}/decision (ARH-D3) on a real server
// with the real pipeline (origin layer, JSON reader), over fake ports: the
// vectors of the contract, the institution and actor taken from the session
// (never the request), the decider's kind and its trail action, the 404 of a
// malformed id only after the decider, 422 for an instant that is not the one it
// spells, stored rows left out without losing the rest, and 503 for an answer
// outside the contract. The framing vectors belong to the shared layers and are covered by
// their own tests. All values and texts are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  AddendumInstitutionLabels,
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
let institutions: () => ReturnType<AddendumInstitutionLabels>;
let store: {
  read: () => Promise<unknown>;
  propose: () => Promise<unknown>;
  openProposals: () => Promise<unknown>;
  decide: () => Promise<unknown>;
};
/** The open proposals of a vector: the legal database's rows and, apart, the names. */
type Listed = {
  institutionId: string;
  institutionSlug: string;
  institutionName: string | null;
};
type Unreadable = { id: string; institutionId: string | null; ownProposal: boolean | null };
type ListedBody = { proposals: Listed[]; unreadable: Unreadable[]; truncated: boolean };
const listedOfBody = (body: unknown) => body as ListedBody;
const listedOf = (v: Vector) => listedOfBody(v.response.body);
const rowsOf = (v: Vector) => ({
  status: "ok",
  proposals: listedOf(v).proposals.map(
    ({ institutionSlug: _slug, institutionName: _name, ...row }) => row,
  ),
  unreadable: listedOf(v).unreadable.map(({ id, institutionId, ownProposal }) => ({
    id,
    institutionId,
    ownProposal,
  })),
  truncated: listedOf(v).truncated,
  skipped: 0,
});
const LABELS: ReadonlyMap<string, { slug: string; name: string | null }> = new Map(
  listedOf(OPEN[0]!).proposals.map((p) => [
    p.institutionId,
    { slug: p.institutionSlug, name: p.institutionName },
  ]),
);
const reset = () => {
  institutions = async () => ({ status: "ok", labels: LABELS });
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
      institutions: (_token, ids) => (calls.push(["institutions", ...ids]), institutions()),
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

/** What the server log says while `run` runs. */
async function logged(run: () => Promise<void>): Promise<string> {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    await run();
    return JSON.stringify(log.mock.calls);
  } finally {
    log.mockRestore();
  }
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
        ? { status: "ok", ...v.response.body, skipped: 0 }
        : Promise.reject(new Error("izmisljena greska"));
    const got = await fetch(await start(), { headers: v.request.headers ?? {} });
    await expectAnswer(got, v);
  });

  it("reads the institution of the session, never another", async () => {
    store.read = async () => ({ status: "ok", ...READ[0]!.response.body, skipped: 0 });
    await fetch(await start(), { headers: READ[0]!.request.headers! });
    expect(calls).toEqual([["read", INSTITUTION]]);
  });

  it("answers the rest and reports it when a stored version is left out", async () => {
    store.read = async () => ({ status: "ok", ...READ[0]!.response.body, skipped: 1 });
    const log = await logged(async () => {
      const got = await fetch(await start(), { headers: READ[0]!.request.headers! });
      expect(got.status).toBe(200);
      expect(await got.json()).toEqual(READ[0]!.response.body);
    });
    expect(log).toContain("institution.legal-addendum.get");
  });

  it("an answer outside the contract is 503", async () => {
    store.read = async () => ({
      status: "ok",
      current: { hr: null, en: null },
      versions: [{}],
      skipped: 0,
    });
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

  const proposing = async (effectiveAt: string) => {
    const v = PROPOSE[0]!;
    store.propose = async () => ({ status: "ok", ...v.response.body });
    const body = { ...v.request.body, effectiveAt };
    return post(await start(), { ...v, request: { ...v.request, body } });
  };

  // Each fits the contract's Instant; none is the instant it spells, or is too far.
  it.each([
    "9999-12-31T24:00:00.000Z",
    "9999-12-31T23:59:60.000Z",
    "2026-01-01T24:00:00.000Z",
    "2026-12-31T23:59:60.000Z",
    "2027-01-01T24:00:00.000Z",
    "2027-01-01T00:00:60.000Z",
    "2027-02-30T00:00:00.000Z",
    "2100-01-01T00:00:00.000Z",
    "9999-12-31T23:59:59.999Z",
  ])("the effective instant %s is 422 and nothing is proposed", async (effectiveAt) => {
    const got = await proposing(effectiveAt);
    expect(got.status).toBe(422);
    expect(await got.json()).toMatchObject({ code: "invalid_input" });
    expect(calls).toEqual([]);
  });

  it("the last instant before 2100 is proposed", async () => {
    expect((await proposing("2099-12-31T23:59:59.999Z")).status).toBe(201);
  });
});

describe("institution.legal-addendum-proposals.get", () => {
  const headers = OPEN[0]!.request.headers!;
  const read = async (extra: Record<string, string> = {}) =>
    fetch(`${await start()}/proposals`, { headers: { ...headers, ...extra } });
  const ids = listedOf(OPEN[0]!).proposals.map((p) => p.institutionId);
  const READS = [
    ["openProposals", DECIDER, 100],
    ["institutions", ...ids],
  ];
  const open = () => {
    store.openProposals = async () => rowsOf(OPEN[0]!);
  };

  it.each(OPEN.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    if (v.code === "forbidden") operator = async () => "not_listed";
    if (v.code === "unauthorized") operator = async () => "unauthenticated";
    store.openProposals = async () =>
      v.response.status === 200 ? rowsOf(v) : Promise.reject(new Error("izmisljena greska"));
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
    expect(calls).toEqual(READS);
  });

  it("marks the caller's own proposal, which they may not decide, and names no one", async () => {
    open();
    const { proposals } = (await (await read()).json()) as { proposals: object[] };
    expect(proposals).toMatchObject([
      { id: "41", ownProposal: false },
      { id: "42", ownProposal: true },
    ]);
    expect(JSON.stringify(proposals)).not.toMatch(/proposedBy|userId/u);
    expect(calls).toEqual(READS);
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

  it("says that there are more proposals than it answers", async () => {
    store.openProposals = async () => ({ ...rowsOf(OPEN[0]!), truncated: true });
    expect(await (await read()).json()).toEqual({ ...OPEN[0]!.response.body, truncated: true });
  });

  it("answers the rest and reports it when a stored proposal has not even an id", async () => {
    store.openProposals = async () => ({ ...rowsOf(OPEN[0]!), skipped: 1 });
    const log = await logged(async () => {
      const got = await read();
      expect(got.status).toBe(200);
      expect(await got.json()).toEqual(OPEN[0]!.response.body);
    });
    expect(log).toContain("institution.legal-addendum-proposals.get");
  });

  it("names a proposal of an institution no one can name as unreadable and reports it", async () => {
    open();
    const [first, second] = ids;
    institutions = async () => ({
      status: "ok",
      labels: new Map([...LABELS].filter(([id]) => id !== first)),
    });
    const log = await logged(async () => {
      const body = listedOfBody(await (await read()).json());
      expect(body.proposals.map((p) => p.institutionId)).toEqual([second]);
      expect(body.unreadable).toEqual([
        {
          id: "41",
          institutionId: first,
          institutionSlug: null,
          institutionName: null,
          ownProposal: false,
        },
      ]);
    });
    expect(log).toContain("institution.legal-addendum-proposals.get");
  });

  // What the store lets through and the contract does not.
  it.each([
    ["blank", " \n\t"],
    ["empty", ""],
    ["too long", "a".repeat(100001)],
  ])(
    "a proposal with %s content is unreadable, reported, and the rest stays",
    async (_n, content) => {
      const rows = rowsOf(OPEN[0]!);
      store.openProposals = async () => ({
        ...rows,
        proposals: rows.proposals.map((p, i) => (i === 0 ? { ...p, content } : p)),
      });
      const [bad, good] = listedOf(OPEN[0]!).proposals;
      const log = await logged(async () => {
        const got = await read();
        expect(got.status).toBe(200);
        expect(await got.json()).toEqual({
          proposals: [good],
          unreadable: [
            {
              id: "41",
              institutionId: bad!.institutionId,
              institutionSlug: bad!.institutionSlug,
              institutionName: bad!.institutionName,
              ownProposal: false,
            },
          ],
          truncated: false,
        });
      });
      expect(log).toContain("institution.legal-addendum-proposals.get");
    },
  );

  it("logs which proposals it cannot show, by id alone", async () => {
    const rows = rowsOf(OPEN[0]!);
    const content = "a".repeat(100001);
    store.openProposals = async () => ({
      ...rows,
      proposals: rows.proposals.map((p, i) => (i === 0 ? { ...p, content } : p)),
      unreadable: [
        { id: "43", institutionId: null, ownProposal: null },
        { id: "not an id", institutionId: null, ownProposal: null },
      ],
      skipped: 1,
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await read();
      const lines = log.mock.calls.map(([line]) => JSON.parse(String(line)) as { event: string });
      expect(lines.filter((line) => line.event === "legal_addendum_rows_left_out")).toEqual([
        {
          event: "legal_addendum_rows_left_out",
          route: "institution.legal-addendum-proposals.get",
          requestId: expect.any(String),
          count: 4,
          ids: ["43", "41"],
        },
      ]);
      expect(JSON.stringify(log.mock.calls)).not.toContain("aaaa");
    } finally {
      log.mockRestore();
    }
  });

  it("rejects an unreadable proposal by the id the list gives", async () => {
    store.decide = async () => ({ status: "ok", id: "43", decision: "rejected", inForceAt: null });
    const { unreadable } = OPEN[1]!.response.body as { unreadable: { id: string }[] };
    const got = await fetch(`${await start()}/${unreadable[1]!.id}/decision`, {
      method: "POST",
      headers: DECIDE[0]!.request.headers!,
      body: JSON.stringify({ approve: false }),
    });
    expect(got.status).toBe(200);
    expect(calls).toContainEqual(["decide", "43", DECIDER, "operator", false]);
  });

  it.each([
    ["unauthenticated", 401],
    ["forbidden", 403],
  ] as const)("names refused as %s are %i, without the proposals", async (status, code) => {
    open();
    institutions = async () => ({ status });
    expect((await read()).status).toBe(code);
  });

  it("unreadable names are 503", async () => {
    open();
    institutions = () => Promise.reject(new Error("izmisljena greska"));
    expect((await read()).status).toBe(503);
  });

  it("an answer outside the contract, as an id that is no id, is 503", async () => {
    store.openProposals = async () => ({
      ...rowsOf(OPEN[0]!),
      proposals: [{ id: "nije-id", institutionId: ids[0] }],
    });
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
