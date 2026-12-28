// IP-6: the places of the reads of team changes in the database pool. Each
// condition of the gate has its own test here; over the real route they are in
// team-changes.integration.test.ts, over the real pool in
// tests/db/team-changes-route.integration.test.ts.
import { readdirSync, readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deferred } from "../../test-support/deferred/index.ts";
import { APP_CONNECTION_TIMEOUT_MS, POOLS } from "../database/index.ts";

import {
  createTeamChangesGate,
  TEAM_CHANGES_PLACES,
  TEAM_CHANGES_WAIT_MS,
  TEAM_CHANGES_WAITING,
  teamChangesPlaces,
} from "./team-changes-gate.ts";

const here = () => new AbortController().signal;
/** A read that ends when the test says so, also when it says so before the read has begun. */
function held() {
  const { promise, resolve, reject } = deferred<string>();
  promise.catch(() => {});
  return { read: vi.fn(() => promise), done: () => resolve("read"), fail: reject };
}
const BUSY = { name: "TeamChangesGateError", reason: "busy" };
const LEFT = { name: "TeamChangesGateError", reason: "left" };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the size of the gate", () => {
  it("follows the size of the pool and leaves most of it to every other route", () => {
    expect(TEAM_CHANGES_PLACES).toBe(teamChangesPlaces(POOLS.main.max));
    expect(TEAM_CHANGES_PLACES).toBe(4);
    expect([1, 2, 5, 10, 20, 25].map(teamChangesPlaces)).toEqual([1, 1, 2, 4, 8, 10]);
    for (let pool = 2; pool <= 100; pool++) {
      expect(teamChangesPlaces(pool)).toBeLessThanOrEqual(pool / 2);
    }
  });

  it("waits for less time than the pool waits for a connection", () => {
    expect(TEAM_CHANGES_WAIT_MS).toBeGreaterThan(0);
    expect(TEAM_CHANGES_WAIT_MS).toBeLessThan(APP_CONNECTION_TIMEOUT_MS);
  });

  it("by default lets in as many as there are places, and no more", async () => {
    const gate = createTeamChangesGate();
    const all = Array.from({ length: TEAM_CHANGES_PLACES + 1 }, () => held());
    const runs = all.map((one) => gate.run(here(), one.read));
    await vi.advanceTimersByTimeAsync(0);
    expect(all.filter((one) => one.read.mock.calls.length === 1)).toHaveLength(TEAM_CHANGES_PLACES);
    all[0]!.done();
    await vi.advanceTimersByTimeAsync(0);
    expect(all.at(-1)!.read).toHaveBeenCalledOnce();
    for (const one of all) one.done();
    await expect(Promise.all(runs)).resolves.toHaveLength(TEAM_CHANGES_PLACES + 1);
  });
});

describe("a place is free again", () => {
  it.each([
    ["when the read succeeds", (one: ReturnType<typeof held>) => one.done()],
    ["when the query fails", (one: ReturnType<typeof held>) => one.fail(new Error("query"))],
    [
      "when the query times out",
      (one: ReturnType<typeof held>) => one.fail(new Error("Query read timeout")),
    ],
  ])("%s", async (_when, end) => {
    const gate = createTeamChangesGate(1, 1_000, 5);
    // Three in a row: a place lost once would stop the second.
    for (let round = 0; round < 3; round++) {
      const one = held();
      const outcome = gate.run(here(), one.read).catch((error: Error) => error.message);
      await vi.advanceTimersByTimeAsync(0);
      expect(one.read).toHaveBeenCalledOnce();
      end(one);
      await outcome;
    }
  });

  it("when a read throws before its first await", async () => {
    const gate = createTeamChangesGate(1, 1_000, 5);
    const broken = () => {
      throw new Error("at once");
    };
    await expect(gate.run(here(), broken)).rejects.toThrow("at once");
    await expect(gate.run(here(), async () => "next")).resolves.toBe("next");
  });

  it("when the client of a running read has left, once its query ends and not sooner", async () => {
    const gate = createTeamChangesGate(1, 1_000, 5);
    const client = new AbortController();
    const one = held();
    const two = held();
    const first = gate.run(client.signal, one.read);
    const second = gate.run(here(), two.read);
    await vi.advanceTimersByTimeAsync(0);
    expect(one.read).toHaveBeenCalledOnce();
    client.abort();
    await vi.advanceTimersByTimeAsync(10);
    // The connection is still taken, so its place is too.
    expect(two.read).not.toHaveBeenCalled();
    one.done();
    await first;
    await vi.advanceTimersByTimeAsync(0);
    expect(two.read).toHaveBeenCalledOnce();
    two.done();
    await second;
  });
});

describe("waiting for a place", () => {
  it("a request whose client leaves never reads and gives up its turn", async () => {
    const gate = createTeamChangesGate(1, 1_000, 5);
    const running = held();
    const gone = held();
    const after = held();
    const client = new AbortController();
    const first = gate.run(here(), running.read);
    const abandoned = gate.run(client.signal, gone.read);
    const last = gate.run(here(), after.read);
    client.abort();
    await expect(abandoned).rejects.toMatchObject(LEFT);
    running.done();
    await first;
    await vi.advanceTimersByTimeAsync(0);
    expect(after.read).toHaveBeenCalledOnce();
    after.done();
    await last;
    expect(gone.read).not.toHaveBeenCalled();
  });

  it("a client that has left before it gets a place never reads, and the place stays free", async () => {
    const gate = createTeamChangesGate(1, 1_000, 5);
    const read = vi.fn(async () => "read");
    await expect(gate.run(AbortSignal.abort(), read)).rejects.toMatchObject(LEFT);
    // It leaves just as its place is given: the gate no longer listens to it, the read has not begun.
    const client = new AbortController();
    const remove = client.signal.removeEventListener.bind(client.signal);
    vi.spyOn(client.signal, "removeEventListener").mockImplementation((...args) => {
      remove(...(args as Parameters<typeof remove>));
      client.abort();
    });
    const running = held();
    const first = gate.run(here(), running.read);
    const second = expect(gate.run(client.signal, read)).rejects.toMatchObject(LEFT);
    running.done();
    await first;
    await second;
    expect(client.signal.aborted).toBe(true);
    expect(read).not.toHaveBeenCalled();
    await expect(gate.run(here(), async () => "next")).resolves.toBe("next");
  });

  it("ends as busy when its time runs out, without reading, then or later", async () => {
    const gate = createTeamChangesGate(1, 1_000, 5);
    const running = held();
    const late = held();
    const first = gate.run(here(), running.read);
    const settled = vi.fn();
    const second = gate.run(here(), late.read).catch(settled);
    await vi.advanceTimersByTimeAsync(999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await second;
    expect(settled).toHaveBeenCalledWith(expect.objectContaining(BUSY));
    running.done();
    await first;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(late.read).not.toHaveBeenCalled();
    await expect(gate.run(here(), async () => "next")).resolves.toBe("next");
  });

  it("goes in the order of arrival", async () => {
    const gate = createTeamChangesGate(1, 1_000, 5);
    const order: number[] = [];
    await Promise.all(
      [1, 2, 3, 4].map((n) =>
        gate.run(here(), async () => {
          order.push(n);
        }),
      ),
    );
    expect(order).toEqual([1, 2, 3, 4]);
  });

  it("holds a bounded number of requests; one more is refused at once", async () => {
    expect(TEAM_CHANGES_WAITING).toBe(512);
    const gate = createTeamChangesGate(1, 1_000, 2);
    const running = held();
    const first = gate.run(here(), running.read);
    const waiting = [gate.run(here(), async () => 1), gate.run(here(), async () => 2)];
    const read = vi.fn(async () => 3);
    await expect(gate.run(here(), read)).rejects.toMatchObject(BUSY);
    expect(read).not.toHaveBeenCalled();
    running.done();
    await first;
    await expect(Promise.all(waiting)).resolves.toEqual([1, 2]);
  });

  it("leaves no timer and no listener behind", async () => {
    const gate = createTeamChangesGate(1, 1_000, 5);
    const client = new AbortController();
    const removed = vi.spyOn(client.signal, "removeEventListener");
    const running = held();
    const first = gate.run(here(), running.read);
    const second = gate.run(client.signal, async () => "read");
    expect(vi.getTimerCount()).toBe(1);
    running.done();
    await Promise.all([first, second]);
    expect(vi.getTimerCount()).toBe(0);
    expect(removed).toHaveBeenCalledOnce();
  });
});

describe("who enters the gate", () => {
  it("only the route of team changes: no save and no other route", () => {
    const users = readdirSync(new URL("../", import.meta.url), { recursive: true })
      .map(String)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .filter((name) =>
        /team-changes-gate|TeamChangesGate/.test(
          readFileSync(new URL(`../${name}`, import.meta.url), "utf8"),
        ),
      )
      .sort();
    expect(users).toEqual([
      "http/evidence-deps.ts",
      "http/index.ts",
      "http/team-changes-gate.ts",
      "http/team-changes.ts",
    ]);
    const deps = readFileSync(new URL("./evidence-deps.ts", import.meta.url), "utf8");
    expect(deps.match(/createTeamChangesGate\(/g)).toHaveLength(1);
    // The index gives out only the two numbers, never a gate another route could enter.
    const index = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    expect(index).not.toMatch(/TeamChangesGate/);
  });
});
