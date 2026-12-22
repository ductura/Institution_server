// NF-STUDENT-OBJASNJENJE: the port of event explanations over a fake
// withActor. The written row is confirmed inside the transaction, and ZD401,
// ZD403, ZD409 and ZD422 are outcomes. Every id, date and text is invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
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
  return { port: createEventExplanations(withRefs(withActor)), seen };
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

// ZNAK-BILJESKA-IZVOZ-SRV: who gets the notes beside a sign with the list.
describe("the notes beside a sign", () => {
  const SIGN = "paste-sign/0a000000-0000-4000-8000-000000000001";
  const rows = [
    row({ supersedes: null }),
    row({ id: PREVIOUS, eventId: SIGN, text: "Izmišljena bilješka.", supersedes: null }),
  ];
  function reading(listed: object[], audience: object[]) {
    const seen: string[] = [];
    const withActor = (async (_token, fn) =>
      fn({
        async query(text) {
          seen.push(text);
          const given = text.includes("app.work_event_explanations") ? listed : audience;
          return { rows: given as never[], rowCount: given.length };
        },
      })) as WithActor;
    return { port: createEventExplanations(withRefs(withActor)), seen };
  }

  it.each([
    ["the owner of a draft", { own: true, state: null }, 2],
    ["a reader of a draft", { own: false, state: "nije_predano" }, 1],
    ["a reader of a submitted work", { own: false, state: "predano" }, 2],
    ["a reader of a work submitted late", { own: false, state: "nakon_roka" }, 2],
    ["a reader the state is not known for", { own: false, state: null }, 1],
  ])("%s", async (_label, audience, count) => {
    const answer = await reading(rows, [audience]).port.listForWork(TOKEN, "r");
    expect(answer.status === "read" ? answer.records : null).toHaveLength(count);
  });

  it("are left out when the audience is not answered, and nothing is asked without them", async () => {
    const none = await reading(rows, []).port.listForWork(TOKEN, "r");
    expect(none).toMatchObject({ status: "read", records: [{ eventId: "pastes/0" }] });
    const plain = reading(rows.slice(0, 1), []);
    await plain.port.listForWork(TOKEN, "r");
    expect(plain.seen).toHaveLength(1);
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
