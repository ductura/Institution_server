// SRV-STANJE: the rule of the presence and its calls, over a stand-in withActor.
import { describe, expect, it, vi } from "vitest";

import { PRESENCE_STATUSES as CONTRACT_STATUSES } from "../contracts/index.ts";
import type { WithActor } from "../database/index.ts";

import { isPresenceBody, PRESENCE_STATUSES, readPresence, writePresence } from "./presence.ts";

const TOKEN = "A".repeat(43);

function standIn(result: () => unknown): {
  withActor: WithActor;
  sql: string[];
  params: unknown[][];
} {
  const sql: string[] = [];
  const params: unknown[][] = [];
  const withActor = (async (_token: string, run: (tx: unknown) => Promise<unknown>) =>
    run({
      query: async (text: string, values: unknown[]) => {
        sql.push(text);
        params.push(values);
        return { rows: [{ status: result() }] };
      },
    })) as unknown as WithActor;
  return { withActor, sql, params };
}

describe("presence rule", () => {
  it("is the three states of the contract, in its order", () => {
    expect([...PRESENCE_STATUSES]).toEqual(["online", "busy", "away"]);
    expect([...CONTRACT_STATUSES]).toEqual([...PRESENCE_STATUSES]);
  });

  it("accepts exactly {status} with a state or null", () => {
    for (const status of [...PRESENCE_STATUSES, null])
      expect(isPresenceBody({ status })).toBe(true);
  });

  it("refuses another word, another type, a key more or less and a non-object", () => {
    for (const body of [
      { status: "offline" },
      { status: "ONLINE" },
      { status: "" },
      { status: 1 },
      { status: undefined },
      {},
      { status: "busy", extra: 1 },
      { state: "busy" },
      ["busy"],
      "busy",
      null,
      undefined,
    ]) {
      expect(isPresenceBody(body)).toBe(false);
    }
  });
});

describe("presence calls", () => {
  it("reads through identity.my_presence, null when none", async () => {
    const none = standIn(() => null);
    expect(await readPresence(TOKEN, none.withActor)).toEqual({ kind: "ok", status: null });
    expect(none.sql).toEqual(["SELECT identity.my_presence() AS status"]);
    const busy = standIn(() => "busy");
    expect(await readPresence(TOKEN, busy.withActor)).toEqual({ kind: "ok", status: "busy" });
  });

  it("writes through identity.set_my_presence with the state as the only parameter", async () => {
    const away = standIn(() => "away");
    expect(await writePresence(TOKEN, "away", away.withActor)).toEqual({
      kind: "ok",
      status: "away",
    });
    expect(away.params).toEqual([["away"]]);
    const cleared = standIn(() => null);
    expect(await writePresence(TOKEN, null, cleared.withActor)).toEqual({
      kind: "ok",
      status: null,
    });
    expect(cleared.params).toEqual([[null]]);
  });

  it("is unauthorized without a well-formed token, and never calls the database", async () => {
    const spy = vi.fn();
    const withActor = spy as unknown as WithActor;
    expect(await readPresence(undefined, withActor)).toEqual({ kind: "unauthorized" });
    expect(await writePresence("short", "busy", withActor)).toEqual({ kind: "unauthorized" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("maps ZD401 and ZD422 and reports anything else as unavailable", async () => {
    const failing = (code: string | undefined): WithActor =>
      (async () => {
        throw Object.assign(new Error("db"), { code });
      }) as unknown as WithActor;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await readPresence(TOKEN, failing("ZD401"))).toEqual({ kind: "unauthorized" });
    expect(await writePresence(TOKEN, "busy", failing("ZD422"))).toEqual({ kind: "invalid" });
    expect(await readPresence(TOKEN, failing("08006"))).toEqual({ kind: "unavailable" });
    expect(await readPresence(TOKEN, failing(undefined))).toEqual({ kind: "unavailable" });
    log.mockRestore();
  });

  it("refuses a state outside the three that the database sent", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await readPresence(TOKEN, standIn(() => "offline").withActor)).toEqual({
      kind: "unavailable",
    });
    log.mockRestore();
  });
});
