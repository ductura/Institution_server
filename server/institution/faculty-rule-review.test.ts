import { describe, expect, it } from "vitest";
import { reviewFacultyRules } from "./faculty-rule-review.ts";
import type { FacultyRuleInput, FacultyRuleVersion } from "./faculty-rules.ts";

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const at = (day: number) => `2026-12-0${day}T08:00:00.000Z`;
const scope = { institutionId: id(1), workType: "essay" } as const;
const legacy: FacultyRuleVersion = {
  origin: "operator",
  versionNo: 1,
  publishedAt: at(1),
  aiPolicy: "prohibited",
  aiPurposes: [],
  evidenceProfile: "basic",
  importAllowed: false,
};
const rule: FacultyRuleInput = {
  workType: "essay",
  basedOnVersionNo: 1,
  aiPolicy: "partially_allowed",
  aiPurposes: ["translation"],
  evidenceProfile: "extended",
  importAllowed: true,
};
const proposal = {
  ...scope,
  kind: "propose" as const,
  actorId: id(2),
  proposalId: id(4),
  at: at(2),
  evidenceRef: "primjer-1",
  reason: "Dvojezični zadatak",
  notice: "Dopušten je prijevod.",
  rule,
};
const approval = {
  ...scope,
  kind: "approve" as const,
  proposalId: id(4),
  actorId: id(3),
  at: at(3),
  reason: "Provjeren primjer prijevoda",
};
const withdrawal = {
  ...scope,
  kind: "withdraw" as const,
  actorId: id(3),
  at: at(4),
  versionNo: 2,
  reason: "Program je promijenjen",
  notice: "Pravilo je povučeno za nove zadatke.",
};
type Events = Parameters<typeof reviewFacultyRules>[2];
const read = (...events: Events) => reviewFacultyRules(scope, [legacy], events);

describe("faculty rules for new assignments only", () => {
  it("keeps the existing publication until another actor approves the exact proposal", () => {
    expect(read(proposal)?.forNewAssignment).toEqual(legacy);
    const result = read(proposal, approval)!;
    expect(result.history[0]).toEqual({ rule: legacy, review: null, withdrawal: null });
    expect(result.forNewAssignment).toEqual({
      versionNo: 2,
      publishedAt: at(3),
      origin: "administrator",
      aiPolicy: "partially_allowed",
      aiPurposes: ["translation"],
      evidenceProfile: "extended",
      importAllowed: true,
    });
    expect(result.history[1]?.review).toEqual({
      proposalId: id(4),
      proposedBy: id(2),
      proposedAt: at(2),
      reason: proposal.reason,
      evidenceRef: proposal.evidenceRef,
      notice: proposal.notice,
      approvedBy: id(3),
      approvedAt: at(3),
      approvalReason: approval.reason,
    });
    expect(result.forExistingAssignment({ ...scope, versionNo: 1 })).toEqual(legacy);
    for (const versionNo of [null, 0, 3, 1.5]) {
      expect(result.forExistingAssignment({ ...scope, versionNo })).toBeNull();
    }
    expect(
      result.forExistingAssignment({ ...scope, institutionId: id(9), versionNo: 1 }),
    ).toBeNull();
    expect(
      result.forExistingAssignment({ ...scope, workType: "short_paper", versionNo: 1 }),
    ).toBeNull();
  });

  it("needs a reason, supporting reference, notice and separate decision in the same scope", () => {
    for (const reason of ["", " \n ", "..."]) {
      expect(read({ ...proposal, reason })).toBeNull();
      expect(read({ ...proposal, evidenceRef: reason })).toBeNull();
      expect(read({ ...proposal, notice: reason })).toBeNull();
      expect(read(proposal, { ...approval, reason })).toBeNull();
      expect(read(proposal, approval, { ...withdrawal, reason })).toBeNull();
      expect(read(proposal, approval, { ...withdrawal, notice: reason })).toBeNull();
    }
    for (const delta of [
      { actorId: id(2) },
      { actorId: "" },
      { proposalId: id(9) },
      { institutionId: id(9) },
      { workType: "short_paper" as const },
      { at: at(1) },
      { at: "yesterday" },
      { rule },
    ])
      expect(read(proposal, { ...approval, ...delta })).toBeNull();
    const mixed = { ...withdrawal, thresholdPercent: 20 };
    expect(read(proposal, approval, mixed)).toBeNull();
    expect(read({ ...proposal, at: "2026-11-30T00:00:00.000Z" })).toBeNull();
    expect(read(approval)).toBeNull();
    expect(read(...([null] as unknown as Events))).toBeNull();
    expect(read(proposal, { ...approval, actorId: [id(2)] as unknown as string })).toBeNull();
    expect(read({ ...proposal, proposalId: [id(4)] as unknown as string })).toBeNull();
    expect(
      reviewFacultyRules({ ...scope, institutionId: [id(1)] as unknown as string }, [], []),
    ).toBeNull();
    expect(read(proposal, proposal)).toBeNull();
    expect(read(proposal, approval, approval)).toBeNull();
  });

  it("honours the existing rule vocabulary, never accepting origin thresholds or stale terms", () => {
    for (const delta of [
      { basedOnVersionNo: null },
      { basedOnVersionNo: 2 },
      { thresholdPercent: 20 },
      { aiPolicy: "prohibited" as const },
      { workType: "short_paper" as const },
    ])
      expect(read({ ...proposal, rule: { ...rule, ...delta } })).toBeNull();
    expect(
      reviewFacultyRules(
        scope,
        [],
        [{ ...proposal, rule: { ...rule, basedOnVersionNo: null } }, approval],
      )?.forNewAssignment?.versionNo,
    ).toBe(1);
    expect(reviewFacultyRules(scope, [{ ...legacy, versionNo: 2 }], [])).toBeNull();
    const rival = { ...proposal, proposalId: id(5) };
    expect(read(proposal, rival, approval, { ...approval, proposalId: id(5) })).toBeNull();
  });

  it("preserves historical assignments and never silently falls back after withdrawal", () => {
    const before = read(proposal, approval)!;
    const after = read(proposal, approval, withdrawal)!;
    expect(after.forNewAssignment).toBeNull();
    expect(after.history[1]?.withdrawal).toEqual(withdrawal);
    expect(after.forExistingAssignment({ ...scope, versionNo: 2 })).toEqual(
      before.forNewAssignment,
    );
    expect(before.history[1]?.withdrawal).toBeNull();
    expect(read(proposal, approval, { ...withdrawal, versionNo: 1 })).toBeNull();
    expect(read(proposal, approval, withdrawal, withdrawal)).toBeNull();
    const next = {
      ...proposal,
      at: at(4),
      proposalId: id(6),
      rule: { ...rule, basedOnVersionNo: 2 },
    };
    const accepted = { ...approval, at: at(5), proposalId: id(6) };
    expect(read(proposal, approval, next, withdrawal, accepted)).toBeNull();
    expect(read(proposal, approval, next, withdrawal, next)).toBeNull();
    const latest = read(proposal, approval, withdrawal, next, accepted)!;
    expect(latest.forNewAssignment?.versionNo).toBe(3);
    expect(latest.history.slice(0, 2)).toEqual(after.history);
  });

  it("copies the terms and freezes the historical evidence", () => {
    const change = structuredClone(proposal);
    const result = read(change, approval, withdrawal)!;
    change.rule.aiPurposes.length = 0;
    change.notice = "Promjena";
    const second = result.history[1]!;
    expect(second.rule.aiPurposes).toEqual(["translation"]);
    expect(second.review?.notice).toBe(proposal.notice);
    for (const snapshot of [
      result,
      result.history,
      second,
      second.rule,
      second.rule.aiPurposes,
      second.review,
      second.withdrawal,
    ]) {
      expect(Object.isFrozen(snapshot)).toBe(true);
    }
  });
});
