// RAZ-4-ULOGE-SRV: the release rule, the wire codes and the roles of a work's
// blocks. Invented sentences only (docs/CODE_STYLE.md: no real works).
import { describe, expect, it } from "vitest";

import {
  MAIN_ROLES,
  PRE_CHECK_FILE,
  ROLE_CODES,
  ROLE_LABELS,
  ROLE_MODEL_V1,
  ROLE_MODEL_V1_RELEASED,
  roleCodeOf,
  roleModelReleased,
  sentenceRolesOf,
  TEST_SET_FILE,
  type RoleWeights,
} from "./index.ts";

const passing = {
  against: TEST_SET_FILE,
  sentences: 500,
  kappa: 0.7,
  f1: Object.fromEntries(MAIN_ROLES.map((role) => [role, 0.75])),
};

describe("roleModelReleased", () => {
  it("releases only at or above every threshold, against the whole test set", () => {
    expect(roleModelReleased(passing)).toBe(true);
    expect(roleModelReleased({ ...passing, kappa: 0.699 })).toBe(false);
    for (const role of MAIN_ROLES) {
      expect(roleModelReleased({ ...passing, f1: { ...passing.f1, [role]: 0.749 } })).toBe(false);
    }
  });

  it("never releases a model measured against the pre-check or a partial sample", () => {
    expect(roleModelReleased({ ...passing, against: PRE_CHECK_FILE })).toBe(false);
    expect(roleModelReleased({ ...passing, sentences: 499 })).toBe(false);
  });

  it("refuses a missing, odd or inherited value instead of guessing", () => {
    const withoutOne = Object.fromEntries(
      Object.entries(passing.f1).filter(([role]) => role !== MAIN_ROLES[0]),
    );
    for (const value of [
      undefined,
      null,
      "da",
      {},
      { ...passing, kappa: Number.NaN },
      { ...passing, kappa: "0.9" },
      { ...passing, f1: null },
      { ...passing, f1: withoutOne },
      { ...passing, f1: Object.create(passing.f1) as object },
    ]) {
      expect(roleModelReleased(value)).toBe(false);
    }
  });

  it("does not release model v1, which is below the threshold", () => {
    expect(ROLE_MODEL_V1_RELEASED).toBe(false);
  });
});

describe("role codes", () => {
  it("has one English code per label, in the order of labels.json", () => {
    expect(ROLE_CODES).toHaveLength(ROLE_LABELS.length);
    expect(ROLE_LABELS.map(roleCodeOf)).toEqual([...ROLE_CODES]);
    expect(roleCodeOf(ROLE_LABELS[0]!)).toBe("thesis");
    expect(roleCodeOf(ROLE_LABELS[5]!)).toBe("claim_without_source");
    expect(roleCodeOf(ROLE_LABELS[8]!)).toBe("other");
    for (const code of ROLE_CODES) expect(code).toMatch(/^[a-z_]+$/);
  });

  it("throws on a label it does not know", () => {
    expect(() => roleCodeOf("constructor")).toThrow();
  });
});

describe("sentenceRolesOf", () => {
  const blocks = [
    { kind: "heading", text: "Uvod u istraživanje" },
    {
      kind: "paragraph",
      text: "Cilj je ovog rada opisati navike čitanja. Podaci su prikupljeni anketom.",
    },
    { kind: "paragraph", text: "" },
    { kind: "paragraph", text: "Zaključuje se da je čitanje važno." },
  ];

  it("gives each sentence its block, code-point range and a code, in document order", () => {
    const roles = sentenceRolesOf(ROLE_MODEL_V1, blocks);
    expect(roles.map((r) => [r.block, r.start, r.end])).toEqual([
      [0, 0, 19],
      [1, 0, 41],
      [1, 42, 72],
      [3, 0, 34],
    ]);
    for (const r of roles) expect(ROLE_CODES).toContain(r.role);
    expect(roles[0]!.role).toBe("other");
  });

  it("never asks the model about a heading", () => {
    const always = (label: string): RoleWeights => ({
      version: "proba",
      labels: ROLE_LABELS,
      weights: { bias: ROLE_LABELS.map((l) => (l === label ? 1 : 0)) },
    });
    const roles = sentenceRolesOf(always(ROLE_LABELS[0]!), blocks);
    expect(roles.map((r) => r.role)).toEqual(["other", "thesis", "thesis", "thesis"]);
  });

  it("gives the same answer for the same text", () => {
    expect(sentenceRolesOf(ROLE_MODEL_V1, blocks)).toEqual(sentenceRolesOf(ROLE_MODEL_V1, blocks));
  });
});
