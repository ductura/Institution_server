// FUN-ASISTENT-POVRATNA-SRV (Daniel 29. 11. 2026., FUN2-P4 to P7): the
// instructions in code for feedback on a practice assignment. All texts are
// invented.
import { describe, expect, it } from "vitest";

import {
  type AssignmentRules,
  composeInstructions,
  composePracticeFeedbackInstructions,
  PRACTICE_FEEDBACK_PURPOSE,
} from "./instructions.ts";
import { purposeCatalog } from "./purpose-catalog.ts";

const RULES: AssignmentRules = { aiPolicy: "partially_allowed", aiPurposes: [] };

describe("composePracticeFeedbackInstructions", () => {
  it("asks for one paragraph of feedback, not a rewrite, after the server preamble", () => {
    const result = composePracticeFeedbackInstructions(RULES, 2);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const lines = result.instructions.split("\n");
    expect(lines[0]).toBe("You are a writing assistant for a university student.");
    expect(lines).toContain("Catalogue version: 2.");
    expect(lines).toContain(
      "Policy: AI use is partially allowed. Stay strictly within the purpose.",
    );
    expect(lines.at(-1)).toContain("in exactly one paragraph");
    expect(lines.at(-1)).toContain("Do not rewrite the paragraph");
  });

  it("is byte-stable and does not depend on the listed purposes", () => {
    const a = composePracticeFeedbackInstructions(RULES, 1);
    const b = composePracticeFeedbackInstructions(
      { aiPolicy: "partially_allowed", aiPurposes: ["proofreading", "translation"] },
      1,
    );
    expect(a).toEqual(b);
    expect(composePracticeFeedbackInstructions(RULES, 1)).toEqual(a);
  });

  it("differs by policy and catalogue version only", () => {
    const texts = new Set(
      (["partially_allowed", "encouraged"] as const).flatMap((aiPolicy) =>
        ([1, 2] as const).map((version) => {
          const result = composePracticeFeedbackInstructions({ aiPolicy, aiPurposes: [] }, version);
          return result.ok ? result.instructions : "";
        }),
      ),
    );
    expect(texts.size).toBe(4);
  });

  it("refuses a prohibited policy, an unknown version and rules outside the closed type", () => {
    expect(
      composePracticeFeedbackInstructions({ aiPolicy: "prohibited", aiPurposes: [] }, 1),
    ).toEqual({
      ok: false,
      outcome: "invalid_request",
      rule: "purpose_not_in_assignment",
    });
    expect(composePracticeFeedbackInstructions(RULES, 3 as 1)).toMatchObject({
      ok: false,
      rule: "purpose_unknown",
    });
    expect(
      composePracticeFeedbackInstructions({ ...RULES, extra: 1 } as unknown as AssignmentRules, 1),
    ).toMatchObject({ ok: false, rule: "rules_invalid" });
  });

  it("the purpose is in no released catalogue, so the ordinary composition refuses it", () => {
    for (const version of [1, 2] as const) {
      const catalog = purposeCatalog(version);
      expect(catalog.ok && catalog.purposes.some((p) => p.key === PRACTICE_FEEDBACK_PURPOSE)).toBe(
        false,
      );
      expect(
        composeInstructions(
          { aiPolicy: "encouraged", aiPurposes: [PRACTICE_FEEDBACK_PURPOSE] },
          { key: PRACTICE_FEEDBACK_PURPOSE },
          version,
        ),
      ).toMatchObject({ ok: false, rule: "purpose_unknown" });
    }
  });
});
