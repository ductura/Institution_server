// NF-A-MENTOR-ZAMJENA-SRV: the adapter of a mentor's temporary substitute over a scripted
// transaction (the SQL and parameters each call sends, the mapping of rows, refusals of rows of an
// unexpected shape). The database itself is db/main/tests/357-mentor-substitution.sql. Every id,
// name and work is invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createMentorSubstitutionStore, mapSubstitution } from "./substitution.ts";

const MENTORSHIP = "00000000-0000-4000-8000-0000000473a1";
const SUBSTITUTE = "00000000-0000-4000-8000-0000000473b1";
const SUBSTITUTION = "00000000-0000-4000-8000-0000000473c1";
const AT = new Date("2026-12-13T09:00:00.000Z");
const LATER = new Date("2027-01-13T09:00:00.000Z");

function scripted(answers: Record<string, unknown>[][]) {
  const calls: { text: string; values: readonly unknown[] }[] = [];
  const withActor = (async (_token, fn) =>
    fn({
      query: async (text: string, values: readonly unknown[] = []) => {
        calls.push({ text, values });
        const rows = answers.shift() ?? [];
        return { rows, rowCount: rows.length };
      },
    } as never)) as WithActor;
  return { store: createMentorSubstitutionStore(withActor), calls };
}

const LIST_ROW = {
  id: SUBSTITUTION,
  part: "mentor",
  mentorshipId: MENTORSHIP,
  assignmentId: "00000000-0000-4000-8000-0000000473d1",
  studentId: "00000000-0000-4000-8000-0000000473e1",
  workType: "master_thesis",
  mentorId: "00000000-0000-4000-8000-0000000473f1",
  mentorGivenName: "Izmišljeni",
  mentorFamilyName: "Mentor",
  substituteId: SUBSTITUTE,
  substituteGivenName: null,
  substituteFamilyName: null,
  startsAt: AT,
  endsAt: LATER,
  status: "pending",
  proposedAt: AT,
  decidedAt: null,
  endedAt: null,
};

describe("the mutations", () => {
  it("propose sends the mentorship, the substitute and the period to the definer", async () => {
    const { store, calls } = scripted([[{ substitutionId: SUBSTITUTION, status: "pending" }]]);
    const input = {
      substituteId: SUBSTITUTE,
      startsAt: AT.toISOString(),
      endsAt: LATER.toISOString(),
    };
    expect(await store.propose("t", MENTORSHIP, input)).toEqual({
      substitutionId: SUBSTITUTION,
      status: "pending",
    });
    expect(calls).toEqual([
      {
        text: expect.stringContaining(
          "app.propose_mentor_substitute($1, $2, $3::timestamptz, $4::timestamptz)",
        ),
        values: [MENTORSHIP, SUBSTITUTE, input.startsAt, input.endsAt],
      },
    ]);
  });

  it("decide sends the confirmation as a boolean, end only the id", async () => {
    const { store, calls } = scripted([
      [{ substitutionId: SUBSTITUTION, status: "declined" }],
      [{ substitutionId: SUBSTITUTION, status: "ended" }],
    ]);
    expect((await store.decide("t", SUBSTITUTION, false)).status).toBe("declined");
    expect((await store.end("t", SUBSTITUTION)).status).toBe("ended");
    expect(calls.map((c) => c.values)).toEqual([[SUBSTITUTION, false], [SUBSTITUTION]]);
    expect(calls[0]?.text).toContain("app.decide_mentor_substitution($1, $2)");
    expect(calls[1]?.text).toContain("app.end_mentor_substitution($1)");
  });

  it.each([[[]], [[{ substitutionId: SUBSTITUTION }]], [[{ substitutionId: 1, status: "ended" }]]])(
    "refuses an answer of another shape: %j",
    async (rows) => {
      const { store } = scripted([rows as Record<string, unknown>[]]);
      await expect(store.end("t", SUBSTITUTION)).rejects.toThrow(
        "invalid mentor substitution answer",
      );
    },
  );
});

describe("the list", () => {
  it("maps names, instants and nulls to the contract shape", async () => {
    const { store } = scripted([[LIST_ROW]]);
    expect(await store.list("t")).toEqual([
      {
        substitutionId: SUBSTITUTION,
        part: "mentor",
        mentorshipId: MENTORSHIP,
        assignmentId: LIST_ROW.assignmentId,
        studentId: LIST_ROW.studentId,
        workType: "master_thesis",
        mentorId: LIST_ROW.mentorId,
        mentorName: { givenName: "Izmišljeni", familyName: "Mentor" },
        substituteId: SUBSTITUTE,
        substituteName: null,
        startsAt: "2026-12-13T09:00:00.000Z",
        endsAt: "2027-01-13T09:00:00.000Z",
        status: "pending",
        proposedAt: "2026-12-13T09:00:00.000Z",
        decidedAt: null,
        endedAt: null,
      },
    ]);
  });

  it.each([
    ["an unknown part", { part: "operator" }],
    ["an instant that is no date", { startsAt: "2026-12-13" }],
    ["a student id of another type", { studentId: 7 }],
  ])("refuses %s", (_what, change) => {
    expect(() => mapSubstitution({ ...LIST_ROW, ...change })).toThrow();
  });
});

describe("the notices", () => {
  it("map each row and read its archive and snooze", async () => {
    const NOTICE = "00000000-0000-4000-8000-0000000474a1";
    const { store, calls } = scripted([
      [
        {
          id: NOTICE,
          kind: "mentor_substitute",
          targetId: MENTORSHIP,
          workType: "master_thesis",
          givenName: "Izmišljena",
          familyName: "Zamjenica",
          startsAt: AT,
          endsAt: LATER,
          status: "active",
          createdAt: AT,
          readAt: null,
        },
      ],
      [{ id: NOTICE, archivedAt: null, snoozedUntil: null }],
    ]);
    const rows = await store.notices("t", null);
    expect(rows).toEqual([
      {
        id: NOTICE,
        kind: "mentor_substitute",
        targetId: MENTORSHIP,
        workType: "master_thesis",
        substituteName: { givenName: "Izmišljena", familyName: "Zamjenica" },
        startsAt: "2026-12-13T09:00:00.000Z",
        endsAt: "2027-01-13T09:00:00.000Z",
        status: "active",
        createdAt: "2026-12-13T09:00:00.000Z",
        readAt: null,
        archivedAt: null,
        snoozedUntil: null,
      },
    ]);
    expect(calls[0]?.text).toContain("institution.list_mentor_substitute_notifications($1)");
    expect(calls[0]?.values).toEqual([null]);
  });
});
