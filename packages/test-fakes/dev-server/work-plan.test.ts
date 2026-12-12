// SRV-PLAN-VERZIJA on the dev fake server: the version of a work's plan, kept
// beside the plan. Invented data only.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const PURPOSE = { nodeId: "1f0e2d3c-4b5a-4968-8776-655443322110", purpose: "Izmisljena svrha." };
const FILLED = { question: "Izmisljeno pitanje?", purposes: [PURPOSE], terms: [] };
const EMPTY = { question: null, purposes: [], terms: [] };

async function setup() {
  const state = createState();
  const headers = { ...(await signIn(state, "student")), ...ORIGIN };
  return { state, headers, documentId: IDS.document };
}

describe("work plan version", () => {
  it("accepts a first write at 0 and raises the version", async () => {
    const { state, headers, documentId } = await setup();
    const path = `/api/v1/works/${documentId}/plan-state`;
    const first = await send(state, path, { headers });
    expect(first.json).toMatchObject({
      stateVersion: "0",
      lastClearedVersion: "0",
      question: null,
    });
    const put = await send(state, path, {
      method: "PUT",
      headers,
      body: { ...FILLED, expectedStateVersion: "0" },
    });
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({
      question: FILLED.question,
      stateVersion: "1",
      lastClearedVersion: "0",
    });
  });

  it("answers 409 for a stale version and leaves the plan unchanged", async () => {
    const { state, headers, documentId } = await setup();
    const path = `/api/v1/works/${documentId}/plan-state`;
    const put = (body: object) => send(state, path, { method: "PUT", headers, body });
    await put({ ...FILLED, expectedStateVersion: "0" });
    const stale = await put({ ...EMPTY, question: "Drugo pitanje?", expectedStateVersion: "0" });
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({ code: "conflict" });
    expect(stale.json).not.toHaveProperty("question");
    expect((await send(state, path, { headers })).json).toMatchObject({
      question: FILLED.question,
      stateVersion: "1",
    });
  });

  it("sets lastClearedVersion when the plan is emptied", async () => {
    const { state, headers, documentId } = await setup();
    const path = `/api/v1/works/${documentId}/plan-state`;
    const put = (body: object) => send(state, path, { method: "PUT", headers, body });
    await put({ ...FILLED, expectedStateVersion: "0" });
    const emptied = await put({ ...EMPTY, expectedStateVersion: "1" });
    expect(emptied.json).toMatchObject({
      question: null,
      purposes: [],
      updatedAt: null,
      stateVersion: "2",
      lastClearedVersion: "2",
    });
  });

  it("is never raised by the old work.plan.put: it is closed, 410 after 401 and 404 (SRV-PLAN-V1-ZATVORI)", async () => {
    const { state, headers, documentId } = await setup();
    const plan = `/api/v1/works/${documentId}/plan`;
    const put = (body: object, path = plan, h: Record<string, string> = headers) =>
      send(state, path, { method: "PUT", headers: h, body });
    const closed = await put(FILLED);
    expect(closed.status).toBe(410);
    expect(closed.json).toMatchObject({ code: "route_retired", messageKey: "errors.routeRetired" });
    expect((await put(EMPTY)).status).toBe(410);
    const read = () => send(state, `${plan}-state`, { headers });
    expect((await read()).json).toMatchObject({ stateVersion: "0", lastClearedVersion: "0" });
    expect((await send(state, plan, { headers })).json).toEqual({
      question: null,
      purposes: [],
      terms: [],
      updatedAt: null,
    });
    // The body is never read: malformed JSON, a wrong shape and another media type are 410 too.
    expect((await put({ question: 1 })).status).toBe(410);
    const raw = (body: string, type: string) =>
      send(state, plan, {
        method: "PUT",
        headers: { ...headers, "content-type": type },
        raw: body,
      });
    expect((await raw("{", "application/json")).status).toBe(410);
    expect((await raw("x", "text/plain")).status).toBe(410);
    // Another's or an unknown work stays 404 before the 410.
    expect((await put(FILLED, "/api/v1/works/izmisljeni-tudji-rad/plan")).status).toBe(404);
  });
});

// SRV-ED-ROKOVI: the student's own deadlines of the chapters, kept with the plan.
describe("chapter deadlines", () => {
  const DUE = { nodeId: PURPOSE.nodeId, dueOn: "2027-01-15" };

  it("keeps them, keeps them on a write without dues and removes them with []", async () => {
    const { state, headers, documentId } = await setup();
    const path = `/api/v1/works/${documentId}/plan-state`;
    const put = (body: object) => send(state, path, { method: "PUT", headers, body });
    expect((await send(state, path, { headers })).json).toMatchObject({ dues: [] });
    const first = await put({ ...EMPTY, dues: [DUE], expectedStateVersion: "0" });
    // A deadline alone keeps the plan.
    expect(first.json).toMatchObject({ dues: [DUE], stateVersion: "1", lastClearedVersion: "0" });
    const kept = await put({ ...FILLED, expectedStateVersion: "1" });
    expect(kept.json).toMatchObject({ dues: [DUE], question: FILLED.question });
    // The old route neither shows nor erases them.
    const old = await send(state, `/api/v1/works/${documentId}/plan`, { headers });
    expect(old.json).not.toHaveProperty("dues");
    const removed = await put({ ...EMPTY, dues: [], expectedStateVersion: "2" });
    expect(removed.json).toMatchObject({ dues: [], stateVersion: "3", lastClearedVersion: "3" });
  });

  it("refuses a day that does not exist and a chapter twice", async () => {
    const { state, headers, documentId } = await setup();
    const path = `/api/v1/works/${documentId}/plan-state`;
    const put = (dues: object[]) =>
      send(state, path, {
        method: "PUT",
        headers,
        body: { ...FILLED, dues, expectedStateVersion: "0" },
      });
    expect((await put([{ ...DUE, dueOn: "2027-02-30" }])).status).toBe(422);
    expect((await put([DUE, { ...DUE, nodeId: DUE.nodeId.toUpperCase() }])).status).toBe(422);
  });
});

describe("glossary aliases (ED-D-POJMOVNIK-SRV)", () => {
  const TERM = { term: "Izmisljeni pojam", definition: "Izmisljena definicija.", kind: "term" };
  const write = async (terms: object[]) => {
    const { state, headers, documentId } = await setup();
    const path = `/api/v1/works/${documentId}/plan`;
    // SRV-PLAN-V1-ZATVORI: written through the versioned route, a fresh work at "0".
    const put = await send(state, `${path}-state`, {
      method: "PUT",
      headers,
      body: { ...EMPTY, terms, expectedStateVersion: "0" },
    });
    return { put, read: () => send(state, path, { headers }) };
  };

  it("keeps the aliases of a term and answers them", async () => {
    const { put, read } = await write([{ ...TERM, aliases: ["Drugi naziv", "Treci naziv"] }]);
    expect(put.status).toBe(200);
    expect((await read()).json).toMatchObject({
      terms: [{ ...TERM, aliases: ["Drugi naziv", "Treci naziv"] }],
    });
  });

  it("keeps an empty list of aliases as none", async () => {
    const { put } = await write([{ ...TERM, aliases: [] }]);
    expect(put.status).toBe(200);
    expect((put.json as { terms: object[] }).terms[0]).not.toHaveProperty("aliases");
  });

  it("refuses a name twice across terms and aliases, case aside", async () => {
    const other = { ...TERM, term: "Drugi pojam" };
    expect((await write([{ ...TERM, aliases: ["izmisljeni POJAM"] }])).put.status).toBe(422);
    expect((await write([{ ...TERM, aliases: ["Naziv", "naziv"] }])).put.status).toBe(422);
    expect((await write([{ ...TERM, aliases: ["Drugi pojam"] }, other])).put.status).toBe(422);
    expect(
      (
        await write([
          { ...TERM, aliases: ["Naziv"] },
          { ...other, aliases: ["NAZIV"] },
        ])
      ).put.status,
    ).toBe(422);
  });

  it("refuses more than ten aliases", async () => {
    const aliases = Array.from({ length: 11 }, (_, i) => `Naziv ${i}`);
    expect((await write([{ ...TERM, aliases }])).put.status).toBe(422);
  });
});
