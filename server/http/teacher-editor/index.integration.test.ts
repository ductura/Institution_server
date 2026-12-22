// The teacher editor routes over a fake store: the cookie, the ids of the
// path, the checked body, every outcome of the store as the contract's status
// and what reaches the store. Every value is invented.
import { afterEach, describe, expect, it } from "vitest";

import type { TeacherEditorStore } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createTeacherEditorRoutes, isCleanText, isStepShape } from "./index.ts";

const TOKEN = "V".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";
const DOCUMENT = "izmisljeni-rad-0001";
const ENTRY = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c01";
const PLAN = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c11";
const ITEM = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c21";
const NODE = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c31";
const MINUTE = "2026-12-10T09:30:00.000Z";

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Answer = { status: string } & Record<string, unknown>;
type Call = { method: keyof TeacherEditorStore; args: unknown[] };

const USAGE = { id: ENTRY, useCount: 2, lastUsedAt: MINUTE };
const STEP = { seq: 1, kind: "response", state: "revised", text: null, createdAt: MINUTE };
const PLAN_BODY = {
  id: PLAN,
  revision: 3,
  createdAt: MINUTE,
  items: [{ id: ITEM, position: 1, text: "Dopuniti uvod.", nodeId: null, steps: [] }],
};
const OK: Record<keyof TeacherEditorStore, Answer> = {
  usage: { status: "ok", entries: [USAGE] },
  bankUsage: { status: "ok", entries: [USAGE] },
  recordUse: { status: "ok", entry: USAGE },
  plans: {
    status: "ok",
    plans: [{ ...PLAN_BODY, items: [{ ...PLAN_BODY.items[0]!, steps: [STEP] }] }],
  },
  createPlan: { status: "ok", plan: PLAN_BODY },
  addStep: { status: "ok", step: STEP },
};

/** A store that answers `answer` (or throws it) for every method and remembers what it was asked. */
async function serve(answer: Answer | Error | null = null) {
  const calls: Call[] = [];
  const make =
    (method: keyof TeacherEditorStore) =>
    async (...args: unknown[]) => {
      calls.push({ method, args });
      if (answer instanceof Error) throw answer;
      return answer ?? OK[method];
    };
  const store = {
    usage: make("usage"),
    bankUsage: make("bankUsage"),
    recordUse: make("recordUse"),
    plans: make("plans"),
    createPlan: make("createPlan"),
    addStep: make("addStep"),
  } as unknown as TeacherEditorStore;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createTeacherEditorRoutes(store),
  });
  return { api: `http://127.0.0.1:${running.port}/api/v1`, calls };
}

const get = (url: string, cookie: string | null = COOKIE) =>
  fetch(url, { headers: cookie === null ? {} : { cookie } });
const post = (
  url: string,
  body?: unknown,
  {
    cookie = COOKIE as string | null,
    type = "application/json",
    raw,
  }: { cookie?: string | null; type?: string | null; raw?: string } = {},
) =>
  fetch(url, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      ...(type === null ? {} : { "content-type": type }),
      ...(cookie === null ? {} : { cookie }),
    },
    ...(raw === undefined && body === undefined ? {} : { body: raw ?? JSON.stringify(body) }),
  });

const REFUSALS: readonly [string, number][] = [
  ["unauthenticated", 401],
  ["not_found", 404],
  ["invalid_input", 422],
  ["conflict", 409],
  ["unavailable", 503],
];

describe("teacher.comment-bank-usage.get", () => {
  it("answers the entries of the store", async () => {
    const { api, calls } = await serve();
    const response = await get(`${api}/teacher/comment-bank-usage`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ entries: [USAGE] });
    expect(calls).toEqual([{ method: "usage", args: [TOKEN] }]);
  });

  it("counts shared entries only for a client that asks with Prefer", async () => {
    const { api, calls } = await serve();
    const response = await fetch(`${api}/teacher/comment-bank-usage`, {
      headers: { cookie: COOKIE, prefer: "include-shared-entries" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ entries: [USAGE] });
    expect(calls).toEqual([{ method: "bankUsage", args: [TOKEN] }]);
  });

  it("is 401 without a session and asks the store nothing", async () => {
    const { api, calls } = await serve();
    expect((await get(`${api}/teacher/comment-bank-usage`, null)).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it.each(REFUSALS)("reads %s of the store as %i", async (status, code) => {
    const { api } = await serve({ status });
    expect((await get(`${api}/teacher/comment-bank-usage`)).status).toBe(code);
  });

  it("is 503 for a thrown error", async () => {
    const { api } = await serve(new Error("izmišljeno"));
    expect((await get(`${api}/teacher/comment-bank-usage`)).status).toBe(503);
  });
});

describe("teacher.comment-bank-use.post", () => {
  it("counts a use of the entry of the path", async () => {
    const { api, calls } = await serve();
    const response = await post(`${api}/teacher/comment-bank/${ENTRY}/uses`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(USAGE);
    expect(calls).toEqual([{ method: "recordUse", args: [TOKEN, ENTRY] }]);
  });

  it("is 401 without a session", async () => {
    const { api, calls } = await serve();
    expect(
      (await post(`${api}/teacher/comment-bank/${ENTRY}/uses`, undefined, { cookie: null })).status,
    ).toBe(401);
    expect(calls).toEqual([]);
  });

  it("is 404 for an entry id that is not one, without the store", async () => {
    const { api, calls } = await serve();
    for (const id of ["nije-id", ENTRY.toUpperCase(), `${ENTRY}0`]) {
      expect((await post(`${api}/teacher/comment-bank/${id}/uses`)).status).toBe(404);
    }
    expect(calls).toEqual([]);
  });

  it.each(REFUSALS)("reads %s of the store as %i", async (status, code) => {
    const { api } = await serve({ status });
    expect((await post(`${api}/teacher/comment-bank/${ENTRY}/uses`)).status).toBe(code);
  });

  it("is 503 for a thrown error", async () => {
    const { api } = await serve(new Error("izmišljeno"));
    expect((await post(`${api}/teacher/comment-bank/${ENTRY}/uses`)).status).toBe(503);
  });
});

describe("work.revision-plans.get", () => {
  it("answers the plans with their steps", async () => {
    const { api, calls } = await serve();
    const response = await get(`${api}/works/${DOCUMENT}/revision-plans`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      plans: (OK.plans as unknown as { plans: unknown[] }).plans,
    });
    expect(calls).toEqual([{ method: "plans", args: [TOKEN, DOCUMENT] }]);
  });

  it("is 401 without a session", async () => {
    const { api } = await serve();
    expect((await get(`${api}/works/${DOCUMENT}/revision-plans`, null)).status).toBe(401);
  });

  it("is 404 for a work id that is not one, without the store", async () => {
    const { api, calls } = await serve();
    expect((await get(`${api}/works/%20x/revision-plans`)).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each(REFUSALS)("reads %s of the store as %i", async (status, code) => {
    const { api } = await serve({ status });
    expect((await get(`${api}/works/${DOCUMENT}/revision-plans`)).status).toBe(code);
  });

  it("is 503 for a thrown error", async () => {
    const { api } = await serve(new Error("izmišljeno"));
    expect((await get(`${api}/works/${DOCUMENT}/revision-plans`)).status).toBe(503);
  });
});

describe("work.revision-plans.post", () => {
  const body = { revision: 3, items: [{ text: "Dopuniti uvod." }] };

  it("creates a plan: 201 with the plan, the items as given", async () => {
    const { api, calls } = await serve();
    const response = await post(`${api}/works/${DOCUMENT}/revision-plans`, {
      revision: 3,
      items: [{ text: "Dopuniti uvod." }, { text: "Popraviti izvore.", nodeId: NODE }],
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(PLAN_BODY);
    expect(calls).toEqual([
      {
        method: "createPlan",
        args: [
          TOKEN,
          DOCUMENT,
          3,
          [{ text: "Dopuniti uvod." }, { text: "Popraviti izvore.", nodeId: NODE }],
          undefined,
        ],
      },
    ]);
  });

  it("accepts thirty items and a text with a tab and a newline", async () => {
    const { api, calls } = await serve();
    const items = Array.from({ length: 30 }, (_, i) => ({ text: `Stavka ${i + 1}.` }));
    expect(
      (await post(`${api}/works/${DOCUMENT}/revision-plans`, { revision: 1, items })).status,
    ).toBe(201);
    expect(
      (
        await post(`${api}/works/${DOCUMENT}/revision-plans`, {
          revision: 1,
          items: [{ text: "Red\n\tdrugi" }],
        })
      ).status,
    ).toBe(201);
    expect(calls).toHaveLength(2);
  });

  it("is 401 without a session, before any body is read", async () => {
    const { api, calls } = await serve();
    const response = await post(`${api}/works/${DOCUMENT}/revision-plans`, body, { cookie: null });
    expect(response.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("is 415 for another content type and 400 for a body that is not JSON", async () => {
    const { api, calls } = await serve();
    const url = `${api}/works/${DOCUMENT}/revision-plans`;
    expect((await post(url, body, { type: "text/plain" })).status).toBe(415);
    expect((await post(url, body, { type: null })).status).toBe(415);
    expect((await post(url, undefined, { raw: "{nije json" })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("is 422 for a body the contract or the text rule refuses, without the store", async () => {
    const { api, calls } = await serve();
    const url = `${api}/works/${DOCUMENT}/revision-plans`;
    const bad: unknown[] = [
      {},
      { revision: 3 },
      { revision: 0, items: body.items },
      { revision: 1.5, items: body.items },
      { revision: "3", items: body.items },
      { revision: 3, items: [] },
      { revision: 3, items: Array.from({ length: 31 }, () => ({ text: "Stavka." })) },
      { ...body, extra: true },
      { revision: 3, items: [{ text: "Stavka.", extra: 1 }] },
      { revision: 3, items: [{ text: "   " }] },
      { revision: 3, items: [{ text: "" }] },
      { revision: 3, items: [{ text: "x".repeat(1001) }] },
      { revision: 3, items: [{ text: "Stavka.", nodeId: "nije-blok" }] },
      { revision: 3, items: [{ text: "Stavka.", nodeId: 5 }] },
      { revision: 3, items: [{ text: "Bidi ‮ tekst" }] },
      { revision: 3, items: [{ text: "Bidi ⁦ tekst" }] },
      { revision: 3, items: [{ text: "Kontrola \u0007 znak" }] },
      { revision: 3, items: [{ text: "é nije NFC" }] },
      { revision: 3, items: [{ text: "Dobro." }, { text: "Loše ‪." }] },
    ];
    for (const value of bad) {
      expect((await post(url, value)).status, JSON.stringify(value).slice(0, 80)).toBe(422);
    }
    expect(calls).toEqual([]);
  });

  it("is 404 for a work id that is not one, without the store", async () => {
    const { api, calls } = await serve();
    expect((await post(`${api}/works/%20x/revision-plans`, body)).status).toBe(404);
    expect(calls).toEqual([]);
  });

  // Only a used request key conflicts here, and this route has no 409 in the contract.
  const CREATE_REFUSALS = REFUSALS.map(([status, code]): [string, number] => [
    status,
    status === "conflict" ? 422 : code,
  ]);

  it.each(CREATE_REFUSALS)("reads %s of the store as %i", async (status, code) => {
    const { api } = await serve({ status });
    expect((await post(`${api}/works/${DOCUMENT}/revision-plans`, body)).status).toBe(code);
  });

  it("is 503 for a thrown error", async () => {
    const { api } = await serve(new Error("izmišljeno"));
    expect((await post(`${api}/works/${DOCUMENT}/revision-plans`, body)).status).toBe(503);
  });
});

describe("work.revision-plan-steps.post", () => {
  const at = (api: string, plan = PLAN, item = ITEM, document = DOCUMENT) =>
    `${api}/works/${document}/revision-plans/${plan}/items/${item}/steps`;

  it("adds a response without text, with the text as null", async () => {
    const { api, calls } = await serve();
    const response = await post(at(api), { kind: "response", state: "revised" });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(STEP);
    expect(calls).toEqual([
      {
        method: "addStep",
        args: [
          TOKEN,
          DOCUMENT,
          PLAN,
          ITEM,
          { kind: "response", state: "revised", text: null },
          undefined,
        ],
      },
    ]);
  });

  it("ARH-S9b: passes the request key lower-cased, beside the step", async () => {
    const { api, calls } = await serve();
    const requestKey = "0F0F0F0F-0000-4000-8000-0000000000AB";
    const response = await post(at(api), { kind: "response", state: "revised", requestKey });
    expect(response.status).toBe(201);
    expect(calls[0]?.args.slice(4)).toEqual([
      { kind: "response", state: "revised", text: null },
      requestKey.toLowerCase(),
    ]);
  });

  it("passes on a note of a response, a reason of a return and an acceptance", async () => {
    const { api, calls } = await serve();
    for (const step of [
      { kind: "response", state: "kept", text: "Ostaje kako jest." },
      { kind: "decision", state: "returned", text: "Nedostaje izvor." },
      { kind: "decision", state: "accepted" },
    ]) {
      expect((await post(at(api), step)).status).toBe(201);
    }
    expect(calls.map((c) => c.args[4])).toEqual([
      { kind: "response", state: "kept", text: "Ostaje kako jest." },
      { kind: "decision", state: "returned", text: "Nedostaje izvor." },
      { kind: "decision", state: "accepted", text: null },
    ]);
  });

  it("is 401 without a session", async () => {
    const { api, calls } = await serve();
    expect(
      (await post(at(api), { kind: "response", state: "kept" }, { cookie: null })).status,
    ).toBe(401);
    expect(calls).toEqual([]);
  });

  it("is 415 and 400 for a body of the wrong type or no JSON", async () => {
    const { api, calls } = await serve();
    expect((await post(at(api), {}, { type: "text/plain" })).status).toBe(415);
    expect((await post(at(api), undefined, { raw: "[" })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("is 422 for a step the contract or its own shape refuses, without the store", async () => {
    const { api, calls } = await serve();
    const bad: unknown[] = [
      {},
      { kind: "response" },
      { kind: "other", state: "revised" },
      { kind: "response", state: "revised", extra: 1 },
      { kind: "response", state: "revised", text: null },
      { kind: "response", state: "revised", requestKey: "nije-uuid" },
      { kind: "response", state: "revised", text: "  " },
      { kind: "response", state: "revised", text: "x".repeat(2001) },
      // Agree with the contract, not with each other.
      { kind: "response", state: "accepted" },
      { kind: "response", state: "returned", text: "Razlog." },
      { kind: "decision", state: "revised" },
      { kind: "decision", state: "kept" },
      { kind: "decision", state: "accepted", text: "Uz prihvaćanje nema teksta." },
      { kind: "decision", state: "returned" },
      { kind: "response", state: "revised", text: "Bidi ‮ tekst" },
      { kind: "decision", state: "returned", text: "Bidi ⁩ razlog" },
      { kind: "decision", state: "returned", text: "Kontrola \u0000 znak" },
      { kind: "decision", state: "returned", text: "é nije NFC" },
    ];
    for (const value of bad) {
      expect((await post(at(api), value)).status, JSON.stringify(value)).toBe(422);
    }
    expect(calls).toEqual([]);
  });

  it("is 404 for a work, plan or item id that is not one, without the store", async () => {
    const { api, calls } = await serve();
    const step = { kind: "response", state: "kept" };
    expect((await post(at(api, PLAN, ITEM, "%20x"), step)).status).toBe(404);
    expect((await post(at(api, "nije-id"), step)).status).toBe(404);
    expect((await post(at(api, PLAN, "nije-id"), step)).status).toBe(404);
    expect((await post(at(api, PLAN.toUpperCase()), step)).status).toBe(404);
    expect((await post(at(api, PLAN, ITEM.toUpperCase()), step)).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each(REFUSALS)("reads %s of the store as %i", async (status, code) => {
    const { api } = await serve({ status });
    expect((await post(at(api), { kind: "response", state: "kept" })).status).toBe(code);
  });

  it("is 503 for a thrown error", async () => {
    const { api } = await serve(new Error("izmišljeno"));
    expect((await post(at(api), { kind: "response", state: "kept" })).status).toBe(503);
  });
});

describe("isCleanText", () => {
  it("allows newline and tab and refuses control, bidi and non-NFC text", () => {
    expect(isCleanText("Čist tekst.\n\tDrugi red.")).toBe(true);
    expect(isCleanText("a\rb")).toBe(false);
    expect(isCleanText("a\u0000b")).toBe(false);
    expect(isCleanText("a\u007fb")).toBe(false);
    expect(isCleanText("a‪b")).toBe(false);
    expect(isCleanText("a‮b")).toBe(false);
    expect(isCleanText("a⁦b")).toBe(false);
    expect(isCleanText("a⁩b")).toBe(false);
    expect(isCleanText("é")).toBe(false);
    expect(isCleanText("é")).toBe(true);
  });
});

describe("isStepShape", () => {
  it("accepts exactly the four shapes of a step", () => {
    expect(isStepShape({ kind: "response", state: "revised" })).toBe(true);
    expect(isStepShape({ kind: "response", state: "kept", text: "Bilješka." })).toBe(true);
    expect(isStepShape({ kind: "decision", state: "accepted" })).toBe(true);
    expect(isStepShape({ kind: "decision", state: "accepted", text: null })).toBe(true);
    expect(isStepShape({ kind: "decision", state: "returned", text: "Razlog." })).toBe(true);
    expect(isStepShape({ kind: "decision", state: "accepted", text: "x" })).toBe(false);
    expect(isStepShape({ kind: "decision", state: "returned" })).toBe(false);
    expect(isStepShape({ kind: "decision", state: "revised" })).toBe(false);
    expect(isStepShape({ kind: "response", state: "returned", text: "x" })).toBe(false);
    expect(isStepShape({ kind: "response", state: "kept", text: "a‮b" })).toBe(false);
  });
});

/** The key as a client may write it; the database gets it in lowercase. */
const REQUEST_KEY = "6A5B4C3D-2E1F-4A0B-9C8D-7E6F5A4B3C99";
const STORED_KEY = REQUEST_KEY.toLowerCase();

describe("work.revision-plans.post with a request key (ARH-S9b)", () => {
  const items = [{ text: "Dopuniti uvod." }];

  it("hands the key to the store in lowercase", async () => {
    const { api, calls } = await serve();
    const body = { revision: 3, items, requestKey: REQUEST_KEY };
    const response = await post(`${api}/works/${DOCUMENT}/revision-plans`, body);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(PLAN_BODY);
    expect(calls).toEqual([
      { method: "createPlan", args: [TOKEN, DOCUMENT, 3, items, STORED_KEY] },
    ]);
  });

  it("is 422 for the key with other content and for a bad key, unread", async () => {
    const { api, calls } = await serve({ status: "conflict" });
    const url = `${api}/works/${DOCUMENT}/revision-plans`;
    const used = await post(url, { revision: 3, items, requestKey: REQUEST_KEY });
    expect(used.status).toBe(422);
    expect(((await used.json()) as { code: string }).code).toBe("invalid_input");
    expect(calls).toHaveLength(1);
    expect((await post(url, { revision: 3, items, requestKey: "nije-uuid" })).status).toBe(422);
    expect(calls).toHaveLength(1);
  });
});
