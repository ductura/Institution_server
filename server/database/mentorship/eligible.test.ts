import { describe, expect, test } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";

import {
  createMentorshipEligibilityReader,
  MENTORSHIP_NOT_ELIGIBLE,
  requireMentorshipEligible,
} from "./eligible.ts";

// SRV-MENTOR-PRAVO: only the boolean of app.actor_mentorship_eligible() leaves
// the database; anything else is an error, never a yes.
const tx = (rows: unknown[], seen: string[] = []): ActorTransaction => ({
  query: async (sql: string) => {
    seen.push(sql);
    return { rows: rows as never[], rowCount: rows.length };
  },
});

describe("requireMentorshipEligible", () => {
  test("passes for true and asks app.actor_mentorship_eligible()", async () => {
    const seen: string[] = [];
    await expect(
      requireMentorshipEligible(tx([{ eligible: true }], seen)),
    ).resolves.toBeUndefined();
    expect(seen).toEqual(["SELECT app.actor_mentorship_eligible() AS eligible"]);
  });

  test("refuses false with the code mentorship_not_eligible", async () => {
    await expect(requireMentorshipEligible(tx([{ eligible: false }]))).rejects.toMatchObject({
      code: MENTORSHIP_NOT_ELIGIBLE,
    });
  });

  test.each([
    [[]],
    [[{ eligible: "true" }]],
    [[{ eligible: null }]],
    [[{ eligible: true }, { eligible: true }]],
  ])("throws a plain error for %j, never the refusal and never a pass", async (rows) => {
    const error = await requireMentorshipEligible(tx(rows)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as { code?: unknown }).code).toBeUndefined();
  });
});

describe("createMentorshipEligibilityReader", () => {
  const over =
    (rows: unknown[]): WithActor =>
    (_token, run) =>
      run(tx(rows));

  test.each([true, false])("reads %s", async (value) => {
    await expect(
      createMentorshipEligibilityReader(over([{ eligible: value }]))("t".repeat(43)),
    ).resolves.toBe(value);
  });

  test("throws on a malformed answer", async () => {
    await expect(
      createMentorshipEligibilityReader(over([{ eligible: 1 }]))("t".repeat(43)),
    ).rejects.toThrow(/expected one boolean/);
  });
});
