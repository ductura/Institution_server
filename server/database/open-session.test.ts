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
    newDeviceHash: Buffer.alloc(32, 1),
  };
  const argumentsOf = async (input: Parameters<ReturnType<typeof createOpenSession>>[0]) => {
    const calls: unknown[][] = [];
    const pool = {
      query: async (sql: string, values: unknown[]) => {
        calls.push([sql, values]);
        return {
          rows: [{ opened: { expires: "1970-01-01T00:00:00+00:00", ["device_kept"]: false } }],
        };
      },
    };
    await createOpenSession(pool as never)(input);
    const [sql, values] = calls[0] as [string, unknown[]];
    expect(sql).toContain(
      "identity.open_session($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)",
    );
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

// KONZ-UREDJAJ-TRAJNI-SRV: the device hashes are the 12th and 13th arguments;
// the answer says whether the presented one was kept.
describe("openSession device", () => {
  const BASE = {
    issuer: "https://issuer.test",
    subject: "sub-demo",
    uniqueId: "demo@demo-fakultet.test",
    homeOrg: "demo-fakultet.test",
    teacherEligible: false,
    tokenHash: Buffer.alloc(32),
    newDeviceHash: Buffer.alloc(32, 2),
  };
  const run = async (
    opened: unknown,
    input: Partial<typeof BASE> & { presentedDeviceHash?: Buffer | null } = {},
  ) => {
    const calls: unknown[][] = [];
    const pool = {
      query: async (_sql: string, values: unknown[]) => {
        calls.push(values);
        return { rows: [{ opened }] };
      },
    };
    const result = await createOpenSession(pool as never)({ ...BASE, ...input });
    return { result, values: calls[0]! };
  };

  it("sends the presented hash, or null, and the fresh one", async () => {
    const presented = Buffer.alloc(32, 3);
    const opened = { expires: "2030-01-01T12:00:00+00:00", ["device_kept"]: true };
    const { values } = await run(opened, { presentedDeviceHash: presented });
    expect(values[11]).toBe(presented);
    expect(values[12]).toBe(BASE.newDeviceHash);
    expect((await run(opened)).values[11]).toBeNull();
  });

  it("answers the expiry and whether the device was kept", async () => {
    const { result } = await run({ expires: "2030-01-01T12:00:00+00:00", ["device_kept"]: true });
    expect(result).toStrictEqual({
      ok: true,
      expires: new Date("2030-01-01T12:00:00Z"),
      deviceKept: true,
    });
  });

  it("throws when the answer is not a ductus_auth login's", async () => {
    await expect(run(null)).rejects.toThrow(/not a ductus_auth login/u);
    await expect(run({ expires: "2030-01-01T12:00:00+00:00" })).rejects.toThrow();
    await expect(run({ expires: "never", ["device_kept"]: false })).rejects.toThrow();
  });
});

// IDE-F1-SRV-AAI-SCOPE: the home scope is the 14th argument, null without one.
describe("openSession home scope", () => {
  const BASE = {
    issuer: "https://issuer.test",
    subject: "sub-demo",
    uniqueId: "demo@demo-fakultet.invalid",
    homeOrg: "demo-fakultet.invalid",
    teacherEligible: false,
    tokenHash: Buffer.alloc(32),
    newDeviceHash: Buffer.alloc(32, 4),
  };
  const valuesOf = async (input: Parameters<ReturnType<typeof createOpenSession>>[0]) => {
    const calls: unknown[][] = [];
    const pool = {
      query: async (_sql: string, values: unknown[]) => {
        calls.push(values);
        return {
          rows: [{ opened: { expires: "2030-01-01T12:00:00+00:00", ["device_kept"]: false } }],
        };
      },
    };
    await createOpenSession(pool as never)(input);
    return calls[0]!;
  };

  it("sends the scope as the fourteenth argument", async () => {
    const values = await valuesOf({ ...BASE, homeScope: "demo-fakultet.invalid" });
    expect(values).toHaveLength(15);
    expect(values[13]).toBe("demo-fakultet.invalid");
  });

  it("sends null without a scope", async () => {
    expect((await valuesOf(BASE))[13]).toBeNull();
    expect((await valuesOf({ ...BASE, homeScope: null }))[13]).toBeNull();
  });

  it("sends the persistent identifier as the fifteenth and last argument, null without one (FAK-14-SRV)", async () => {
    expect((await valuesOf({ ...BASE, persistentId: "pid-demo" }))[14]).toBe("pid-demo");
    expect((await valuesOf(BASE))[14]).toBeNull();
  });
});
