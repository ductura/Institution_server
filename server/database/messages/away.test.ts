// POST-SRV-ODSUTNOST: the away port asks identity.my_away and identity.set_my_away, maps no row to
// no period, the database's refusals to outcomes, and throws on anything the database does not
// promise. All values are invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createAwayPort } from "./away.ts";

const STARTS = new Date("2026-12-21T08:00:00.000Z");
const ENDS = new Date("2026-12-28T08:00:00.000Z");
const NOTE = "Izmišljeno: na terenu do kraja tjedna.";
const PERIOD = {
  startsAt: "2026-12-21T08:00:00.000Z",
  endsAt: "2026-12-28T08:00:00.000Z",
  note: NOTE,
};

function fakeWithActor(rows: unknown[], seen: { sql: string; args: readonly unknown[] }[] = []) {
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<R>(sql: string, args?: readonly unknown[]) {
        seen.push({ sql, args: args ?? [] });
        return { rows: rows as R[], rowCount: rows.length };
      },
    });
  return withActor;
}
const failing =
  (code: string): WithActor =>
  async () => {
    throw Object.assign(new Error("refused"), { code });
  };

describe("away port", () => {
  it("reads no period as null and not active", async () => {
    expect(await createAwayPort(fakeWithActor([])).read("t")).toEqual({
      status: "ok",
      state: { away: null, active: false },
    });
  });

  it("reads the period and whether it holds now", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createAwayPort(
      fakeWithActor([{ startsAt: STARTS, endsAt: ENDS, note: NOTE, active: true }], seen),
    );
    expect(await port.read("t")).toEqual({ status: "ok", state: { away: PERIOD, active: true } });
    expect(seen[0]?.sql).toContain("identity.my_away()");
  });

  it("writes the three parts, or three nulls to clear", async () => {
    const seen: { sql: string; args: readonly unknown[] }[] = [];
    const port = createAwayPort(
      fakeWithActor([{ startsAt: STARTS, endsAt: ENDS, note: NOTE, active: false }], seen),
    );
    expect(await port.write("t", PERIOD)).toEqual({
      status: "ok",
      state: { away: PERIOD, active: false },
    });
    expect(seen[0]?.args).toEqual([PERIOD.startsAt, PERIOD.endsAt, NOTE]);
    const cleared: { sql: string; args: readonly unknown[] }[] = [];
    expect(await createAwayPort(fakeWithActor([], cleared)).write("t", null)).toEqual({
      status: "ok",
      state: { away: null, active: false },
    });
    expect(cleared[0]?.args).toEqual([null, null, null]);
    expect(cleared[0]?.sql).toContain("identity.set_my_away(");
  });

  it("maps the refusals and rethrows anything else", async () => {
    expect(await createAwayPort(failing("ZD401")).read("t")).toEqual({ status: "unauthorized" });
    for (const code of ["ZD422", "22P05", "22P02", "22008", "22007"]) {
      expect(await createAwayPort(failing(code)).write("t", PERIOD)).toEqual({
        status: "invalid_input",
      });
    }
    await expect(createAwayPort(failing("XX000")).read("t")).rejects.toThrow();
  });

  it("throws on two rows or a malformed one", async () => {
    const row = { startsAt: STARTS, endsAt: ENDS, note: NOTE, active: true };
    for (const rows of [
      [row, row],
      [{ ...row, note: 1 }],
      [{ ...row, active: "true" }],
      [{ ...row, endsAt: "nope" }],
    ]) {
      await expect(createAwayPort(fakeWithActor(rows)).read("t")).rejects.toThrow();
    }
  });
});
