// ARH-S7c: the port of the operator's one-time APS code over a fake withActor
// and a fake ductus_auth pool; invented values only.
import { describe, expect, it } from "vitest";

import { createOperatorApsCodes } from "./operator-aps-code.ts";
import type { WithActor } from "./with-actor.ts";

const CODE = Buffer.alloc(32, 1);
const STATE = Buffer.alloc(32, 2);
const TOKEN = "izmisljeni-token-operatera-0000000000000001";
const SUBJECT = "00000000-0000-4000-8000-0000000000a1";

function fake(issueAnswer: unknown[] | Error = [], redeemAnswer: unknown[] | Error = []) {
  const calls: {
    pool: "app" | "auth";
    token?: string | null | undefined;
    text: string;
    values: unknown;
  }[] = [];
  const withActor: WithActor = async (token, fn) =>
    fn({
      query: async (text, values) => {
        calls.push({ pool: "app", token, text, values });
        if (issueAnswer instanceof Error) throw issueAnswer;
        return { rows: issueAnswer as never[], rowCount: issueAnswer.length };
      },
    });
  const auth = () => ({
    query: async (text: string, values: unknown) => {
      calls.push({ pool: "auth", text, values });
      if (redeemAnswer instanceof Error) throw redeemAnswer;
      return { rows: redeemAnswer, rowCount: redeemAnswer.length };
    },
  });
  return { codes: createOperatorApsCodes(withActor, auth as never), calls };
}
const refusal = (code: string) => Object.assign(new Error(code), { code });

describe("operatorApsCodes.issue", () => {
  it("sends only the two hashes over the session's withActor", async () => {
    const { codes, calls } = fake([{ expires_at: "2026-12-21T10:01:00Z" }]);
    expect(await codes.issue(TOKEN, CODE, STATE)).toEqual({
      status: "issued",
      expiresAt: new Date("2026-12-21T10:01:00Z"),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.pool).toBe("app");
    expect(calls[0]?.token).toBe(TOKEN);
    expect(calls[0]?.text).toContain("app.operator_aps_code_issue($1::bytea, $2::bytea)");
    expect(calls[0]?.values).toEqual([CODE, STATE]);
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD422", "invalid"],
  ])("maps %s to %s", async (code, status) => {
    const { codes } = fake(refusal(code));
    expect(await codes.issue(TOKEN, CODE, STATE)).toEqual({ status });
  });

  it("throws any other error and a malformed answer", async () => {
    await expect(fake(refusal("XX000")).codes.issue(TOKEN, CODE, STATE)).rejects.toThrow();
    await expect(fake([]).codes.issue(TOKEN, CODE, STATE)).rejects.toThrow(/malformed/u);
    await expect(
      fake([{ expires_at: "nije-vrijeme" }]).codes.issue(TOKEN, CODE, STATE),
    ).rejects.toThrow(/malformed/u);
  });

  it.each([
    ["a short code hash", Buffer.alloc(31), STATE],
    ["a long state hash", CODE, Buffer.alloc(33)],
  ])("refuses %s without asking the database", async (_case, code, state) => {
    const { codes, calls } = fake([{ expires_at: "2026-12-21T10:01:00Z" }]);
    expect(await codes.issue(TOKEN, code, state)).toEqual({ status: "invalid" });
    expect(calls).toEqual([]);
  });
});

describe("operatorApsCodes.redeem", () => {
  const row = {
    subject: SUBJECT,
    confirmedAt: "2026-12-21T10:00:00Z",
    expiresAt: "2026-12-21T10:15:00Z",
  };

  it("returns the operator over the ductus_auth pool, behind the role check", async () => {
    const { codes, calls } = fake([], [{ allowed: true, rows: [row] }]);
    expect(await codes.redeem(CODE, STATE)).toEqual({
      subject: SUBJECT,
      confirmedAt: new Date(row.confirmedAt),
      expiresAt: new Date(row.expiresAt),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.pool).toBe("auth");
    expect(calls[0]?.text).toContain("identity.operator_aps_code_redeem($1::bytea, $2::bytea)");
    expect(calls[0]?.text).toContain("'ductus_auth'");
    expect(calls[0]?.values).toEqual([CODE, STATE]);
  });

  it("null when nothing is redeemed", async () => {
    expect(await fake([], [{ allowed: true, rows: null }]).codes.redeem(CODE, STATE)).toBeNull();
  });

  it("throws on a connection that is not a ductus_auth login", async () => {
    await expect(
      fake([], [{ allowed: false, rows: null }]).codes.redeem(CODE, STATE),
    ).rejects.toThrow(/ductus_auth/u);
    await expect(fake([], []).codes.redeem(CODE, STATE)).rejects.toThrow(/ductus_auth/u);
  });

  it.each([
    ["two rows", [row, row]],
    ["no subject", [{ ...row, subject: "nije-uuid" }]],
    ["a bad time", [{ ...row, expiresAt: "nije-vrijeme" }]],
    ["not a list", { ...row }],
  ])("throws on %s", async (_case, rows) => {
    await expect(fake([], [{ allowed: true, rows }]).codes.redeem(CODE, STATE)).rejects.toThrow(
      /malformed/u,
    );
  });

  it("refuses a malformed hash without asking the database", async () => {
    const { codes, calls } = fake([], [{ allowed: true, rows: [row] }]);
    expect(await codes.redeem(Buffer.alloc(16), STATE)).toBeNull();
    expect(await codes.redeem(CODE, Buffer.alloc(0))).toBeNull();
    expect(calls).toEqual([]);
  });
});
