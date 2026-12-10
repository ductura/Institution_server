// NF-STUDENT-OBJASNJENJE: the port of event explanations over a fake
// withActor. The written row is confirmed inside the transaction, and ZD401,
// ZD403, ZD409 and ZD422 are outcomes. Every id, date and text is invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { createEventExplanations } from "./event-explanations.ts";

const TOKEN = "izmisljeni-token-studenta-0000000000000001";
const ID = "00000000-0000-4000-8000-0000000000e1";
const PREVIOUS = "00000000-0000-4000-8000-0000000000e0";
const AT = new Date("2026-12-09T09:15:00.000Z");
const INPUT = { eventId: "pastes/0", context: "dictated", text: null, supersedes: PREVIOUS };

const row = (over: Record<string, unknown> = {}) => ({
  id: ID,
  eventId: "pastes/0",
  context: "dictated",
  text: null,
  supersedes: PREVIOUS,
  createdAt: AT,
  ...over,
});

function port(answer: unknown) {
  const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ text, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { port: createEventExplanations(withActor), seen };
}
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });

describe("createEventExplanations", () => {
  it("adds through the work-keyed RPC and confirms the stored row", async () => {
    const { port: p, seen } = port([row()]);
    expect(await p.addToWork(TOKEN, "izmisljeni-rad", INPUT)).toEqual({
      status: "added",
      record: { ...INPUT, id: ID, createdAt: "2026-12-09T09:15:00.000Z" },
    });
    expect(seen[0]?.text).toContain("app.add_work_event_explanation(");
    expect(seen[0]?.values).toEqual(["izmisljeni-rad", "pastes/0", "dictated", null, PREVIOUS]);
  });

  it("throws when the stored row is not the explanation sent, or no row comes back", async () => {
    await expect(
      port([row({ supersedes: null })]).port.addToWork(TOKEN, "r", INPUT),
    ).rejects.toThrow("unconfirmed");
    await expect(port([]).port.addToWork(TOKEN, "r", INPUT)).rejects.toThrow("unconfirmed");
    await expect(
      port([row({ context: "verdict" })]).port.addToWork(TOKEN, "r", INPUT),
    ).rejects.toThrow("invalid event explanation row");
  });

  it.each([
    ["ZD401", "unauthorized"],
    ["ZD403", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid_input"],
  ])("answers %s as %s", async (code, status) => {
    expect(await port(sqlError(code)).port.addToWork(TOKEN, "r", INPUT)).toEqual({ status });
  });

  it("lists the trail and maps refusals; anything else is thrown", async () => {
    const { port: p, seen } = port([row({ supersedes: null, text: "Bilješke." })]);
    expect(await p.listForWork(TOKEN, "r")).toMatchObject({
      status: "read",
      records: [{ text: "Bilješke." }],
    });
    expect(seen[0]?.text).toContain("app.work_event_explanations($1::text)");
    expect(await port(sqlError("ZD403")).port.listForWork(TOKEN, "r")).toEqual({
      status: "not_found",
    });
    await expect(port(sqlError("XX000")).port.listForWork(TOKEN, "r")).rejects.toThrow();
  });
});

describe("parseBody", () => {
  it("takes the body the declaration domain takes, else null", () => {
    const { port: p, seen } = port([]);
    expect(p.parseBody({ eventId: "pastes/0", context: "dictated" })).toEqual({
      eventId: "pastes/0",
      context: "dictated",
      text: null,
      supersedes: null,
    });
    expect(p.parseBody({ eventId: "pastes/0", context: "other" })).toBeNull();
    expect(seen).toHaveLength(0);
  });
});
