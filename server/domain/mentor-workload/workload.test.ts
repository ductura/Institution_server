import { describe, expect, it } from "vitest";

import { MENTOR_WORKLOAD_LIMIT, parseMentorWorkload } from "./workload.ts";

const AT = "2026-12-11T09:30:00.123456+00:00";
const row = (over: Record<string, unknown> = {}) => ({
  asOf: AT,
  mentorId: "00000000-0000-4000-8000-00000000a101",
  givenName: "Vesna",
  familyName: "Zorić",
  mentees: 2,
  awaitingReview: 1,
  ...over,
});

describe("parseMentorWorkload", () => {
  it("keeps the database's rows and order and names nobody else", () => {
    const second = row({
      mentorId: "00000000-0000-4000-8000-00000000a102",
      givenName: null,
      familyName: null,
      mentees: 0,
      awaitingReview: 0,
    });
    expect(parseMentorWorkload({ asOf: AT, mentors: [row(), second] })).toEqual({
      asOf: new Date("2026-12-11T09:30:00.123Z"),
      mentors: [
        {
          mentorId: "00000000-0000-4000-8000-00000000a101",
          name: { givenName: "Vesna", familyName: "Zorić" },
          mentees: 2,
          awaitingReview: 1,
        },
        {
          mentorId: "00000000-0000-4000-8000-00000000a102",
          name: null,
          mentees: 0,
          awaitingReview: 0,
        },
      ],
    });
  });

  it("reads no mentor (json_agg over no row) as an empty list", () => {
    expect(parseMentorWorkload({ asOf: AT, mentors: null })).toEqual({
      asOf: new Date("2026-12-11T09:30:00.123Z"),
      mentors: [],
    });
  });

  it.each([
    ["no object", null],
    ["a list", []],
    ["no instant", { mentors: null }],
    ["an instant that does not parse", { asOf: "jučer", mentors: null }],
    ["no list", { asOf: AT }],
    ["a list that is an object", { asOf: AT, mentors: {} }],
    [
      "a row of another instant",
      { asOf: AT, mentors: [row({ asOf: "2026-12-11T09:30:01+00:00" })] },
    ],
    ["an extra key", { asOf: AT, mentors: [row({ studentId: "x" })] }],
    ["a missing key", { asOf: AT, mentors: [(({ mentees: _, ...rest }) => rest)(row())] }],
    [
      "an uppercase id",
      { asOf: AT, mentors: [row({ mentorId: "00000000-0000-4000-8000-00000000A101" })] },
    ],
    ["a negative count", { asOf: AT, mentors: [row({ mentees: -1 })] }],
    ["a fraction", { asOf: AT, mentors: [row({ awaitingReview: 0.5 })] }],
    ["a count as text", { asOf: AT, mentors: [row({ mentees: "2" })] }],
    ["a count past integer", { asOf: AT, mentors: [row({ mentees: 2_147_483_648 })] }],
    [
      "a waiting work without a mentee",
      { asOf: AT, mentors: [row({ mentees: 0, awaitingReview: 1 })] },
    ],
    ["half a name", { asOf: AT, mentors: [row({ familyName: null })] }],
    ["an empty name", { asOf: AT, mentors: [row({ givenName: "" })] }],
    ["a name past 255 code points", { asOf: AT, mentors: [row({ givenName: "ž".repeat(256) })] }],
    ["a mentor twice", { asOf: AT, mentors: [row(), row({ mentees: 1, awaitingReview: 0 })] }],
  ])("refuses %s", (_, value) => {
    expect(parseMentorWorkload(value)).toBeNull();
  });

  it("accepts a name of exactly 255 code points and refuses more rows than the limit", () => {
    const long = "ž".repeat(255);
    expect(
      parseMentorWorkload({ asOf: AT, mentors: [row({ givenName: long })] })?.mentors[0]?.name,
    ).toEqual({
      givenName: long,
      familyName: "Zorić",
    });
    const many = Array.from({ length: MENTOR_WORKLOAD_LIMIT + 1 }, (_, i) =>
      row({ mentorId: `00000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}` }),
    );
    expect(parseMentorWorkload({ asOf: AT, mentors: many })).toBeNull();
    expect(parseMentorWorkload({ asOf: AT, mentors: many.slice(1) })?.mentors).toHaveLength(
      MENTOR_WORKLOAD_LIMIT,
    );
  });
});
