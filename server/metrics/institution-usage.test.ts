import { describe, expect, it } from "vitest";

import { toInstitutionUsage, usageMonthStart } from "./institution-usage.ts";

const SEATS = [
  { role: "student", allowed: 200, occupied: 3 },
  { role: "teacher", allowed: 20, occupied: 2 },
  { role: "network_engineer", allowed: null, occupied: 1 },
  { role: "institution_admin", allowed: 2, occupied: 1 },
];
const RAW = {
  asOf: "2026-12-09T23:00:00+00:00",
  month: "2026-12",
  seats: SEATS,
  providers: [
    { provider: "izmisljeni-a", requests: 3, costMicro: 1200 },
    { provider: "izmisljeni-b", requests: 1, costMicro: 250 },
  ],
  refusedRequests: 1,
  databaseBytes: 52_428_800,
  objectBytes: null,
};

describe("usageMonthStart", () => {
  it("leaves the current month to the database without a month", () => {
    expect(usageMonthStart(undefined)).toEqual({ monthStart: null });
  });

  it("takes any well-formed month; a later one is the database's refusal", () => {
    expect(usageMonthStart("2026-12")).toEqual({ monthStart: "2026-12-01" });
    expect(usageMonthStart("2000-01")).toEqual({ monthStart: "2000-01-01" });
    expect(usageMonthStart("2099-12")).toEqual({ monthStart: "2099-12-01" });
  });

  it.each([
    "2026-13",
    "2026-00",
    "1999-12",
    "2100-01",
    "2026-1",
    "2026-12-01",
    " 2026-12",
    "",
    "prosinac",
  ])("refuses the month %j", (month) => {
    expect(usageMonthStart(month)).toBeUndefined();
  });
});

describe("toInstitutionUsage", () => {
  it("maps the database's totals to the answer", () => {
    expect(toInstitutionUsage(RAW, "2026-12-01")).toEqual({
      month: "2026-12",
      asOf: "2026-12-09T23:00:00.000Z",
      seats: SEATS,
      assistant: {
        providers: [
          { providerId: "izmisljeni-a", requests: 3, estimatedCostMicroEur: 1200 },
          { providerId: "izmisljeni-b", requests: 1, estimatedCostMicroEur: 250 },
        ],
        refusedRequests: 1,
      },
      storage: {
        serverDatabaseBytes: 52_428_800,
        objectBytes: null,
        objectSource: "not_available",
      },
    });
  });

  it("takes the month the database chose when none was asked", () => {
    expect(toInstitutionUsage({ ...RAW, month: "2027-01" }, null).month).toBe("2027-01");
    expect(() => toInstitutionUsage({ ...RAW, month: "2027-1" }, null)).toThrow(/invalid answer/u);
  });

  it("keeps a past month without seats and storage", () => {
    const past = { ...RAW, month: "2026-10", seats: null, databaseBytes: null, providers: [] };
    expect(toInstitutionUsage(past, "2026-10-01")).toMatchObject({
      seats: null,
      assistant: { providers: [], refusedRequests: 1 },
      storage: { serverDatabaseBytes: null, objectBytes: null },
    });
  });

  it("never passes on a field the database might add, such as a person", () => {
    const raw = {
      ...RAW,
      student_id: "izmisljeni-student",
      seats: SEATS.map((s) => ({ ...s, userIds: ["izmisljeni"] })),
      providers: [{ provider: "izmisljeni-a", requests: 1, costMicro: 1, student: "izmisljeni" }],
    };
    expect(JSON.stringify(toInstitutionUsage(raw, "2026-12-01"))).not.toMatch(
      /izmisljeni-student|user|"student"\s*:/u,
    );
  });

  it.each([
    ["not an object", null],
    ["another month", { ...RAW, month: "2026-11" }],
    ["a malformed month", { ...RAW, month: "2026-12-01" }],
    ["no cutoff", { ...RAW, asOf: null }],
    ["a cutoff that is no instant", { ...RAW, asOf: "jučer" }],
    ["a negative total", { ...RAW, refusedRequests: -1 }],
    ["a fractional total", { ...RAW, refusedRequests: 1.5 }],
    ["a total as text", { ...RAW, refusedRequests: "1" }],
    ["a missing total", { ...RAW, refusedRequests: undefined }],
    ["object bytes from nowhere", { ...RAW, objectBytes: 10 }],
    ["seats without storage", { ...RAW, databaseBytes: null }],
    ["storage without seats", { ...RAW, seats: null }],
    ["three roles", { ...RAW, seats: SEATS.slice(1) }],
    ["roles out of order", { ...RAW, seats: [SEATS[1], SEATS[0], SEATS[2], SEATS[3]] }],
    ["an unknown role", { ...RAW, seats: [{ ...SEATS[0], role: "mentor" }, ...SEATS.slice(1)] }],
    [
      "too many allowed",
      { ...RAW, seats: [{ ...SEATS[0], allowed: 1_000_001 }, ...SEATS.slice(1)] },
    ],
    ["providers not a list", { ...RAW, providers: {} }],
    ["a provider twice", { ...RAW, providers: [RAW.providers[0], RAW.providers[0]] }],
    [
      "a malformed provider",
      { ...RAW, providers: [{ ...RAW.providers[0], provider: "Izmišljeni" }] },
    ],
    ["a provider without cost", { ...RAW, providers: [{ provider: "a", requests: 1 }] }],
    [
      "more than 64 providers",
      {
        ...RAW,
        providers: Array.from({ length: 65 }, (_, i) => ({
          provider: `p${i}`,
          requests: 1,
          costMicro: 0,
        })),
      },
    ],
  ])("refuses an invalid answer: %s", (_name, raw) => {
    expect(() => toInstitutionUsage(raw, "2026-12-01")).toThrow(/invalid answer/u);
  });
});
