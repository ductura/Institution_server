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

  it("is raised by the old work.plan.put too", async () => {
    const { state, headers, documentId } = await setup();
    const plan = `/api/v1/works/${documentId}/plan`;
    const put = (body: object) => send(state, plan, { method: "PUT", headers, body });
    await put(FILLED);
    const read = () => send(state, `${plan}-state`, { headers });
    expect((await read()).json).toMatchObject({ stateVersion: "1", lastClearedVersion: "0" });
    await put(EMPTY);
    expect((await read()).json).toMatchObject({ stateVersion: "2", lastClearedVersion: "2" });
    expect((await send(state, plan, { headers })).json).toEqual({
      question: null,
      purposes: [],
      terms: [],
      updatedAt: null,
    });
  });
});
