// ANON-OCJENJIVANJE-SRV: the port of anonymous grading over a fake withActor. Invented data only.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import { ANONYMOUS_GRADING_SQL, anonymousGradingViewOf, createAnonymousGrading } from "./index.ts";

const TOKEN = "izmisljeni_token_sesije_0123456789abcdefghi";
const ID = "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a41";
const AT = new Date("2026-12-19T10:15:00.000Z");
const ROW = { state: "hidden", changedAt: AT, changedByName: "Vesna Vesnić", ungraded: 2 };

function fake(answer: (text: string, values: readonly unknown[]) => unknown[]) {
  const calls: { token: string | null | undefined; text: string; values: readonly unknown[] }[] =
    [];
  const withActor = (async (token, fn) => {
    const tx: ActorTransaction = {
      query: async (text, values = []) => {
        calls.push({ token, text, values });
        const rows = answer(text, values) as never[];
        return { rows, rowCount: rows.length };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { store: createAnonymousGrading(withActor), calls };
}
const thrown = (code: string) => () => {
  throw Object.assign(new Error("refused"), { code });
};

describe("createAnonymousGrading", () => {
  it("reads the state through the one RPC, under the session", async () => {
    const { store, calls } = fake(() => [ROW]);
    expect(await store.read(TOKEN, ID)).toEqual({
      status: "ok",
      view: {
        state: "hidden",
        changedAt: "2026-12-19T10:15:00.000Z",
        changedByName: "Vesna Vesnić",
        ungradedCount: 2,
      },
    });
    expect(calls).toEqual([{ token: TOKEN, text: ANONYMOUS_GRADING_SQL.read, values: [ID] }]);
  });

  it("reads the state with whether work has started, in one statement", async () => {
    for (const worksStarted of [true, false]) {
      const { store, calls } = fake(() => [{ ...ROW, worksStarted }]);
      expect(await store.readSecond(TOKEN, ID)).toEqual({
        status: "ok",
        view: {
          state: "hidden",
          changedAt: "2026-12-19T10:15:00.000Z",
          changedByName: "Vesna Vesnić",
          ungradedCount: 2,
          worksStarted,
        },
      });
      expect(calls).toEqual([
        { token: TOKEN, text: ANONYMOUS_GRADING_SQL.readSecond, values: [ID] },
      ]);
    }
  });

  it("writes the value and reveals, answering whether anything was recorded", async () => {
    const put = fake(() => [{ changed: true }]);
    expect(await put.store.put(TOKEN, ID, false)).toEqual({ status: "ok", changed: true });
    expect(put.calls[0]).toEqual({
      token: TOKEN,
      text: ANONYMOUS_GRADING_SQL.put,
      values: [ID, false],
    });
    const reveal = fake(() => [{ changed: false }]);
    expect(await reveal.store.reveal(TOKEN, ID)).toEqual({ status: "ok", changed: false });
    expect(reveal.calls[0]?.text).toBe(ANONYMOUS_GRADING_SQL.reveal);
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD422", "invalid"],
    ["ZD409", "conflict"],
    ["XX000", "unavailable"],
  ])("maps %s to %s for every call", async (code, status) => {
    const { store } = fake(thrown(code));
    expect(await store.read(TOKEN, ID)).toEqual({ status });
    expect(await store.readSecond(TOKEN, ID)).toEqual({ status });
    expect(await store.put(TOKEN, ID, true)).toEqual({ status });
    expect(await store.reveal(TOKEN, ID)).toEqual({ status });
  });

  it("is unavailable for an answer of another shape", async () => {
    for (const rows of [[], [ROW, ROW], [{ ...ROW, state: "shown" }], [{ ...ROW, ungraded: -1 }]]) {
      expect(await fake(() => rows).store.read(TOKEN, ID)).toEqual({ status: "unavailable" });
    }
    for (const rows of [[], [ROW], [{ ...ROW, worksStarted: "t" }], [{ worksStarted: true }]]) {
      expect(await fake(() => rows).store.readSecond(TOKEN, ID)).toEqual({ status: "unavailable" });
    }
    for (const rows of [[], [{ changed: "true" }], [{ changed: true }, { changed: true }]]) {
      expect(await fake(() => rows).store.put(TOKEN, ID, true)).toEqual({ status: "unavailable" });
      expect(await fake(() => rows).store.reveal(TOKEN, ID)).toEqual({ status: "unavailable" });
    }
  });
});

describe("anonymousGradingViewOf", () => {
  it("accepts off without a change and refuses a change without its time", () => {
    expect(
      anonymousGradingViewOf({ state: "off", changedAt: null, changedByName: null, ungraded: 0 }),
    ).toEqual({ state: "off", changedAt: null, changedByName: null, ungradedCount: 0 });
    expect(() =>
      anonymousGradingViewOf({
        state: "hidden",
        changedAt: null,
        changedByName: null,
        ungraded: 0,
      }),
    ).toThrow();
    expect(() => anonymousGradingViewOf({ ...ROW, changedByName: "x".repeat(513) })).toThrow();
    expect(() => anonymousGradingViewOf({ ...ROW, changedAt: "2026-12-19" })).toThrow();
    expect(() => anonymousGradingViewOf(undefined)).toThrow();
  });
});
