// NF-A-MENTOR-ZAMJENA-SRV: the shapes of the mentor substitution contract. Each is closed: nothing
// but identifiers, the kind of work, the two teachers' names, the period and its state; never a
// reason for an absence, a text of a work, a grade or a measure of the writing (PRODUCT §5 rules
// 1-4, §3). Every id, name and work is invented.
import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import {
  MentorSubstituteNotificationsPage,
  MentorSubstitutionList,
  mentorSubstitutionRoutes,
} from "./index.ts";

const ROW = {
  substitutionId: "00000000-0000-4000-8000-0000000475a1",
  part: "student",
  mentorshipId: "00000000-0000-4000-8000-0000000475b1",
  assignmentId: "00000000-0000-4000-8000-0000000475c1",
  studentId: "00000000-0000-4000-8000-0000000475d1",
  workType: "master_thesis",
  mentorId: "00000000-0000-4000-8000-0000000475e1",
  mentorName: { givenName: "Izmišljeni", familyName: "Mentor" },
  substituteId: "00000000-0000-4000-8000-0000000475f1",
  substituteName: null,
  startsAt: "2026-12-14T08:00:00.000Z",
  endsAt: "2027-01-14T08:00:00.000Z",
  status: "scheduled",
  proposedAt: "2026-12-13T08:00:00.000Z",
  decidedAt: "2026-12-13T09:00:00.000Z",
  endedAt: null,
};
const NOTICE = {
  id: "00000000-0000-4000-8000-0000000476a1",
  kind: "mentor_substitute",
  targetId: ROW.mentorshipId,
  workType: "master_thesis",
  substituteName: { givenName: "Izmišljena", familyName: "Zamjenica" },
  startsAt: ROW.startsAt,
  endsAt: ROW.endsAt,
  status: "active",
  createdAt: "2026-12-13T09:00:00.000Z",
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
};
const route = (id: string) => mentorSubstitutionRoutes.find((r) => r.id === id)!;
const bodyOf = (id: string) => (route(id).request as { body: TSchema }).body;

describe("the shapes as published", () => {
  it("take a well-formed list and page", () => {
    expect(Value.Check(MentorSubstitutionList, { substitutions: [ROW] })).toBe(true);
    expect(
      Value.Check(MentorSubstituteNotificationsPage, { notifications: [NOTICE], nextBefore: null }),
    ).toBe(true);
  });

  it("refuse a reason for the absence or any other field", () => {
    expect(Value.Check(MentorSubstitutionList, { substitutions: [{ ...ROW, reason: "x" }] })).toBe(
      false,
    );
    expect(
      Value.Check(MentorSubstituteNotificationsPage, {
        notifications: [{ ...NOTICE, aiShare: 0 }],
        nextBefore: null,
      }),
    ).toBe(false);
  });

  it("know only the four parts and the six states", () => {
    expect(
      Value.Check(MentorSubstitutionList, { substitutions: [{ ...ROW, part: "operator" }] }),
    ).toBe(false);
    expect(
      Value.Check(MentorSubstitutionList, { substitutions: [{ ...ROW, status: "suspicious" }] }),
    ).toBe(false);
  });

  it("a notice is of its one kind only", () => {
    const page = { notifications: [{ ...NOTICE, kind: "mentor_changed" }], nextBefore: null };
    expect(Value.Check(MentorSubstituteNotificationsPage, page)).toBe(false);
  });

  it("the proposal takes exactly the substitute and a UTC period, no reason", () => {
    const body = bodyOf("mentorship.substitution.post");
    const ok = { substituteId: ROW.substituteId, startsAt: ROW.startsAt, endsAt: ROW.endsAt };
    expect(Value.Check(body, ok)).toBe(true);
    expect(Value.Check(body, { ...ok, reason: "bolovanje" })).toBe(false);
    expect(Value.Check(body, { ...ok, startsAt: "2026-12-14" })).toBe(false);
  });

  it("the decision is confirm or decline and answers a decided state", () => {
    const decision = route("mentorship.substitution-decision.post");
    expect(
      Value.Check(bodyOf("mentorship.substitution-decision.post"), { decision: "confirm" }),
    ).toBe(true);
    expect(
      Value.Check(bodyOf("mentorship.substitution-decision.post"), { decision: "approve" }),
    ).toBe(false);
    const answer = decision.responses[0].body;
    expect(Value.Check(answer, { substitutionId: ROW.substitutionId, status: "pending" })).toBe(
      false,
    );
    expect(Value.Check(answer, { substitutionId: ROW.substitutionId, status: "active" })).toBe(
      true,
    );
  });
});
