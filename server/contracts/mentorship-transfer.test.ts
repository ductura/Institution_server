// NF-A-MENTOR-PRIJENOS-SRV: the shapes of the mentorship transfer contract. The preview and the
// student's notice are closed: nothing but identifiers, kinds, roles, course names and the new
// mentor's name, never a text of a work, a grade or a measure of the writing (PRODUCT §5 rules
// 1-4, §3). Every id, name and work is invented.
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { MentorChangeNotificationsPage, MentorshipTransferPreview, ROUTES } from "./index.ts";

const MENTORSHIP = "00000000-0000-4000-8000-0000023043b1";
const PREVIEW = {
  mentorships: [
    { mentorshipId: MENTORSHIP, workType: "master_thesis", startedAt: "2026-10-01T08:00:00.000Z" },
  ],
  committees: [{ documentId: "izmisljeni-rad-01", role: "chair" }],
  courses: [
    {
      courseId: "00000000-0000-4000-8000-0000023043a2",
      name: "Izmišljeni kolegij",
      academicYear: "2026/2027",
      holder: false,
    },
  ],
};
const NOTICE = {
  id: "00000000-0000-4000-8000-0000023043c1",
  kind: "mentor_changed",
  targetId: MENTORSHIP,
  workType: "master_thesis",
  mentorName: { givenName: "Izmišljena", familyName: "Mentorica" },
  createdAt: "2026-12-12T09:00:00.000Z",
  readAt: null,
  archivedAt: null,
  snoozedUntil: null,
};

describe("the shapes as published", () => {
  it("take a well-formed preview and page", () => {
    expect(Value.Check(MentorshipTransferPreview, PREVIEW)).toBe(true);
    expect(
      Value.Check(MentorChangeNotificationsPage, { notifications: [NOTICE], nextBefore: null }),
    ).toBe(true);
  });

  it("a notice is of its one kind only", () => {
    const page = { notifications: [{ ...NOTICE, kind: "mentorship_opened" }], nextBefore: null };
    expect(Value.Check(MentorChangeNotificationsPage, page)).toBe(false);
  });

  it("the role revocation may carry the preview, and still answers without it", () => {
    const revocation = ROUTES.find((route) => route.id === "institution.role-revocation.post")!;
    const body = revocation.responses.find((answer) => answer.status === 200)!.body!;
    expect(Value.Check(body, { revoked: false })).toBe(true);
    expect(Value.Check(body, { revoked: true, pendingTransfer: PREVIEW })).toBe(true);
    expect(Value.Check(body, { revoked: true, pendingTransfer: { mentorships: [] } })).toBe(false);
  });
});

describe("the contract shapes", () => {
  it("the preview takes no text of a work, grade or measure: unknown fields are refused", () => {
    expect(Value.Check(MentorshipTransferPreview, { ...PREVIEW, aiShare: 0 })).toBe(false);
    expect(
      Value.Check(MentorshipTransferPreview, {
        ...PREVIEW,
        mentorships: [{ ...PREVIEW.mentorships[0], title: "Izmišljeni naslov" }],
      }),
    ).toBe(false);
  });

  it("a committee role is chair or member, a work type one of the four theses", () => {
    expect(
      Value.Check(MentorshipTransferPreview, {
        ...PREVIEW,
        committees: [{ documentId: "izmisljeni-rad-01", role: "mentor" }],
      }),
    ).toBe(false);
    expect(
      Value.Check(MentorshipTransferPreview, {
        ...PREVIEW,
        mentorships: [{ ...PREVIEW.mentorships[0], workType: "essay" }],
      }),
    ).toBe(false);
  });
});
