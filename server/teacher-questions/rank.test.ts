import { describe, expect, it } from "vitest";

import { QUESTION_KINDS, type QuestionCandidate, type QuestionKind } from "./kinds.ts";
import {
  acceptance,
  DEFAULT_LIMIT,
  DEFAULT_PER_KIND,
  rankCandidates,
  recordChoice,
} from "./rank.ts";

const c = (kind: QuestionKind, block: number): QuestionCandidate => ({
  kind,
  messageKey: `teacherQuestions.${kind}`,
  params: { quote: "Izmišljena rečenica." },
  anchor: { block, start: 0, end: 20 },
});
const order = (list: QuestionCandidate[]) => list.map((q) => `${q.kind}@${q.anchor.block}`);

describe("acceptance", () => {
  it("is 0.5 without feedback and moves with the teachers' choices", () => {
    expect(acceptance(undefined)).toBe(0.5);
    expect(acceptance({ accepted: 3, rejected: 1 })).toBe(4 / 6);
    expect(acceptance({ accepted: 0, rejected: 8 })).toBe(0.1);
  });

  it("counts a negative, fractional or non-finite count as 0", () => {
    expect(acceptance({ accepted: -4, rejected: 1.5 })).toBe(0.5);
    expect(acceptance({ accepted: Number.NaN, rejected: Number.POSITIVE_INFINITY })).toBe(0.5);
  });
});

describe("recordChoice", () => {
  it("adds one choice without changing the input", () => {
    const before = { absoluteClaim: { accepted: 1, rejected: 0 } };
    const after = recordChoice(recordChoice(before, "absoluteClaim", false), "undefinedTerm", true);
    expect(before).toEqual({ absoluteClaim: { accepted: 1, rejected: 0 } });
    expect(after).toEqual({
      absoluteClaim: { accepted: 1, rejected: 1 },
      undefinedTerm: { accepted: 1, rejected: 0 },
    });
  });
});

describe("rankCandidates", () => {
  const list = [
    c("thinSection", 0),
    c("absoluteClaim", 2),
    c("unsourcedNumber", 1),
    c("absoluteClaim", 1),
  ];

  it("without feedback, orders by kind precedence, then by place", () => {
    expect(order(rankCandidates(list, {}))).toEqual([
      "unsourcedNumber@1",
      "absoluteClaim@1",
      "absoluteClaim@2",
      "thinSection@0",
    ]);
  });

  it("learns from accepted and rejected suggestions", () => {
    const feedback = {
      thinSection: { accepted: 9, rejected: 1 },
      unsourcedNumber: { accepted: 0, rejected: 6 },
    };
    expect(order(rankCandidates(list, feedback))).toEqual([
      "thinSection@0",
      "absoluteClaim@1",
      "absoluteClaim@2",
      "unsourcedNumber@1",
    ]);
  });

  it("keeps at most perKind of one kind and at most limit in all", () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      c(i % 2 === 0 ? "absoluteClaim" : "conclusionStep", i),
    );
    expect(rankCandidates(many, {})).toHaveLength(6);
    expect(rankCandidates(many, {}, 4, 10)).toHaveLength(4);
    expect(rankCandidates(many, {}, -1)).toEqual([]);
    expect(rankCandidates([], {})).toEqual([]);
    expect(DEFAULT_LIMIT).toBe(10);
  });

  it("takes a limit or perKind that is not an integer as its default, never as no cap", () => {
    const many = Array.from({ length: 40 }, (_, i) => c(QUESTION_KINDS[i % 7]!, i));
    const capped = rankCandidates(many, {});
    expect(capped).toHaveLength(DEFAULT_LIMIT);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 2.5]) {
      expect(rankCandidates(many, {}, bad)).toEqual(capped);
      expect(rankCandidates(many, {}, DEFAULT_LIMIT, bad)).toEqual(capped);
    }
    expect(rankCandidates(many, {}, 40, Number.NaN)).toHaveLength(7 * DEFAULT_PER_KIND);
    expect(rankCandidates(many, {}, 3, -2)).toEqual([]);
  });

  it("does not change its input and gives the same order every time", () => {
    const copy = [...list];
    expect(rankCandidates(list, {})).toEqual(rankCandidates(list, {}));
    expect(list).toEqual(copy);
  });
});
