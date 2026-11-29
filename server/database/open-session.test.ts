import { describe, expect, it } from "vitest";

import { affiliationArguments, createOpenSession } from "./open-session.ts";

// SRV-1403: what the ten-argument identity.open_session receives as source
// and scope; the database decides again (pgTAP 187).
describe("affiliationArguments", () => {
  it("sends no affiliation without the fact, whatever is attached", () => {
    expect(affiliationArguments({ teacherEligible: false })).toStrictEqual([null, null]);
    expect(
      affiliationArguments({
        teacherEligible: false,
        staffAffiliation: { source: "eduPersonScopedAffiliation", scope: "demo.test" },
      }),
    ).toStrictEqual([null, null]);
  });

  it("sends the source, and the scope only for a scoped value", () => {
    expect(
      affiliationArguments({
        teacherEligible: true,
        staffAffiliation: { source: "eduPersonScopedAffiliation", scope: "demo.test" },
      }),
    ).toStrictEqual(["eduPersonScopedAffiliation", "demo.test"]);
    expect(
      affiliationArguments({
        teacherEligible: true,
        staffAffiliation: { source: "eduPersonAffiliation" },
      }),
    ).toStrictEqual(["eduPersonAffiliation", null]);
  });

  it("sends a bare fact as an unscoped hrEduPersonAffiliation value, as the older forms did", () => {
    expect(affiliationArguments({ teacherEligible: true })).toStrictEqual([
      "hrEduPersonAffiliation",
      null,
    ]);
  });
});

// F4S-V4-STUDENT: the eleventh argument is the student fact, true only for true.
describe("openSession", () => {
  const BASE = {
    issuer: "https://issuer.test",
    subject: "sub-demo",
    uniqueId: "demo@demo-fakultet.test",
    homeOrg: "demo-fakultet.test",
    teacherEligible: false,
    tokenHash: Buffer.alloc(32),
  };
  const argumentsOf = async (input: Parameters<ReturnType<typeof createOpenSession>>[0]) => {
    const calls: unknown[][] = [];
    const pool = {
      query: async (sql: string, values: unknown[]) => {
        calls.push([sql, values]);
        return { rows: [{ expires: new Date(0) }] };
      },
    };
    await createOpenSession(pool as never)(input);
    const [sql, values] = calls[0] as [string, unknown[]];
    expect(sql).toContain("identity.open_session($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)");
    return values;
  };

  it("sends the student fact as the eleventh argument", async () => {
    expect((await argumentsOf({ ...BASE, studentEligible: true }))[10]).toBe(true);
    expect((await argumentsOf({ ...BASE, studentEligible: false }))[10]).toBe(false);
  });

  it("sends false without the fact or for anything but true", async () => {
    expect((await argumentsOf(BASE))[10]).toBe(false);
    expect((await argumentsOf({ ...BASE, studentEligible: "true" as never }))[10]).toBe(false);
  });
});
