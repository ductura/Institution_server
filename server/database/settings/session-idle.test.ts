// MAIN-FIX-ISTEK: the reader of network.session_idle_minutes for the idle
// tracker, over a fake withActor with invented tokens and values. The SQL
// side (ZD401, NULL, the one key) is db/main/tests/030-institution-access-matrix.sql.
import { describe, expect, it } from "vitest";

import { createIdleMinutesFor, IDLE_MINUTES_CACHE_MS } from "./session-idle.ts";

type Answer = { rows: unknown[] } | Error;

function fakeWithActor(answer: (token: string) => Answer) {
  const calls: { token: string; sql: string }[] = [];
  const withActor = (async (token: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      async query(sql: string) {
        calls.push({ token, sql });
        const result = answer(token);
        if (result instanceof Error) throw result;
        return { ...result, rowCount: result.rows.length };
      },
    })) as never;
  return { withActor, calls };
}

const TOKEN_A = "izmisljeni-token-a";
const TOKEN_B = "izmisljeni-token-b";

describe("createIdleMinutesFor", () => {
  it("reads the value through settings.session_idle_minutes() for the caller's token", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [{ minutes: 60 }] }));
    expect(await createIdleMinutesFor(withActor)(TOKEN_A)).toBe(60);
    expect(calls).toEqual([
      { token: TOKEN_A, sql: "SELECT settings.session_idle_minutes() AS minutes" },
    ]);
  });

  it("gives null when nothing is stored, and null for a malformed row or any failure", async () => {
    const cases: Answer[] = [
      { rows: [{ minutes: null }] },
      { rows: [] },
      { rows: [{ minutes: 60 }, { minutes: 60 }] },
      { rows: [{ minutes: "60" }] },
      { rows: [{ minutes: 60.5 }] },
      Object.assign(new Error("not authenticated"), { code: "ZD401" }),
      new Error("connection refused"),
    ];
    for (const answer of cases) {
      const { withActor } = fakeWithActor(() => answer);
      expect(await createIdleMinutesFor(withActor)(TOKEN_A)).toBeNull();
    }
  });

  it("reuses a read for the same token for 60 s, then reads again", async () => {
    let clock = 0;
    let stored = 60;
    const { withActor, calls } = fakeWithActor(() => ({ rows: [{ minutes: stored }] }));
    const read = createIdleMinutesFor(withActor, { now: () => clock });
    expect(await read(TOKEN_A)).toBe(60);
    stored = 90;
    clock = IDLE_MINUTES_CACHE_MS - 1;
    expect(await read(TOKEN_A)).toBe(60);
    expect(calls).toHaveLength(1);
    // Another token is its own read.
    expect(await read(TOKEN_B)).toBe(90);
    clock = IDLE_MINUTES_CACHE_MS;
    expect(await read(TOKEN_A)).toBe(90);
    expect(calls.map((c) => c.token)).toEqual([TOKEN_A, TOKEN_B, TOKEN_A]);
  });

  it("clear() empties the cache, gives how many entries it held, and the next read asks again (MI-ALATI-SRV)", async () => {
    let stored = 60;
    const { withActor, calls } = fakeWithActor(() => ({ rows: [{ minutes: stored }] }));
    const read = createIdleMinutesFor(withActor, { now: () => 0 });
    expect(read.clear()).toBe(0);
    await read(TOKEN_A);
    await read(TOKEN_B);
    stored = 90;
    expect(read.clear()).toBe(2);
    expect(read.clear()).toBe(0);
    expect(await read(TOKEN_A)).toBe(90);
    expect(calls).toHaveLength(3);
  });

  it("caches a stored null, but never a failure", async () => {
    let answer: Answer = new Error("database down");
    const { withActor, calls } = fakeWithActor(() => answer);
    const read = createIdleMinutesFor(withActor, { now: () => 0 });
    expect(await read(TOKEN_A)).toBeNull();
    answer = { rows: [{ minutes: 60 }] };
    expect(await read(TOKEN_A)).toBe(60);
    expect(calls).toHaveLength(2);

    const unset = fakeWithActor(() => ({ rows: [{ minutes: null }] }));
    const readUnset = createIdleMinutesFor(unset.withActor, { now: () => 0 });
    expect(await readUnset(TOKEN_A)).toBeNull();
    expect(await readUnset(TOKEN_A)).toBeNull();
    expect(unset.calls).toHaveLength(1);
  });

  it("keeps at most `capacity` tokens and refuses a capacity below one", async () => {
    const { withActor, calls } = fakeWithActor(() => ({ rows: [{ minutes: 45 }] }));
    const read = createIdleMinutesFor(withActor, { now: () => 0, capacity: 1 });
    await read(TOKEN_A);
    await read(TOKEN_B);
    await read(TOKEN_A);
    expect(calls).toHaveLength(3);
    expect(() => createIdleMinutesFor(withActor, { capacity: 0 })).toThrow(/capacity/u);
  });
});
