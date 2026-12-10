// SRV-STANJE: the contract, the domain rule and the database name the same states.
import { readFileSync } from "node:fs";

import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { ProfilePresence, PRESENCE_STATUSES as CONTRACT } from "../../contracts/index.ts";
import { isPresenceBody, PRESENCE_STATUSES } from "../../profile/index.ts";

describe("presence rule", () => {
  it("is the same in the contract and the domain", () => {
    expect([...CONTRACT]).toEqual([...PRESENCE_STATUSES]);
    for (const status of [...PRESENCE_STATUSES, null, "offline", 1, undefined]) {
      expect(Value.Check(ProfilePresence, { status })).toBe(isPresenceBody({ status }));
    }
  });

  it("is the same in the migration", () => {
    const sql = readFileSync(
      new URL("../../../db/main/migrations/20261221920000_user_presence.sql", import.meta.url),
      "utf8",
    );
    const list = PRESENCE_STATUSES.map((s) => `'${s}'`).join(", ");
    expect(sql.split(`IN (${list})`).length - 1).toBe(2);
  });
});
