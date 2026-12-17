// IDE-F1-SRV-AAI-SCOPE: the home scope of a login from eduPersonScopedAffiliation.
// Synthetic claims only: every subject and organisation is invented (.invalid).
import { describe, expect, it } from "vitest";

import { homeScopeFromClaims, SCOPED_AFFILIATION_VALUES } from "./home-scope.ts";

const SUB = { sub: "sub-demo" };

describe("homeScopeFromClaims", () => {
  it("takes the scope of a scoped affiliation, alongside hrEduPersonAffiliation", () => {
    const claims = {
      ...SUB,
      hrEduPersonAffiliation: ["student"],
      eduPersonScopedAffiliation: ["student@fak-a.invalid", "member@fak-a.invalid"],
    };
    expect(homeScopeFromClaims(claims)).toBe("fak-a.invalid");
    expect(
      homeScopeFromClaims({ ...SUB, eduPersonScopedAffiliation: "employee@fak-a.invalid" }),
    ).toBe("fak-a.invalid");
  });

  it("accepts every value of the eduPerson vocabulary and nothing else", () => {
    for (const value of SCOPED_AFFILIATION_VALUES) {
      expect(
        homeScopeFromClaims({ ...SUB, eduPersonScopedAffiliation: [`${value}@fak-a.invalid`] }),
      ).toBe("fak-a.invalid");
    }
    for (const value of ["djelatnik", "Student", " student", "admin", ""]) {
      expect(
        homeScopeFromClaims({ ...SUB, eduPersonScopedAffiliation: [`${value}@fak-a.invalid`] }),
      ).toBeNull();
    }
  });

  it("folds ASCII case and edge blanks of the scope, as a home organisation", () => {
    expect(
      homeScopeFromClaims({ ...SUB, eduPersonScopedAffiliation: ["student@ FAK-A.Invalid "] }),
    ).toBe("fak-a.invalid");
  });

  it("is null without the attribute or with an empty one", () => {
    expect(homeScopeFromClaims(SUB)).toBeNull();
    expect(homeScopeFromClaims({ ...SUB, hrEduPersonAffiliation: ["student"] })).toBeNull();
    for (const empty of ["", [], [""], null, {}, 7]) {
      expect(homeScopeFromClaims({ ...SUB, eduPersonScopedAffiliation: empty })).toBeNull();
    }
  });

  it("is null for an unknown scope: no DNS name, one label, too long or unsafe", () => {
    const bad = [
      "student",
      "student@",
      "@fak-a.invalid",
      "student@fak-a",
      "student@fak_a.invalid",
      "student@fak-a.invalid.",
      "student@.fak-a.invalid",
      "student@-fak.invalid",
      "student@fak a.invalid",
      "student@fak-a.invalid/x",
      "student@fäk.invalid",
      "student@fak-a.invalid\u0000",
      "student@fak\u200b-a.invalid",
      `student@${"a".repeat(250)}.invalid`,
    ];
    for (const member of bad) {
      expect(
        homeScopeFromClaims({ ...SUB, eduPersonScopedAffiliation: [member] }),
        member,
      ).toBeNull();
    }
  });

  it("picks none when the members name two different scopes", () => {
    expect(
      homeScopeFromClaims({
        ...SUB,
        eduPersonScopedAffiliation: ["student@fak-a.invalid", "employee@fak-b.invalid"],
      }),
    ).toBeNull();
  });

  it("ignores an unreadable member but reads the others", () => {
    expect(
      homeScopeFromClaims({
        ...SUB,
        eduPersonScopedAffiliation: ["student@bad_scope", "student@fak-a.invalid"],
      }),
    ).toBe("fak-a.invalid");
  });

  it("reads no list that is too long, has a hole or a value that is not a string", () => {
    const many = Array.from({ length: 33 }, () => "student@fak-a.invalid");
    expect(homeScopeFromClaims({ ...SUB, eduPersonScopedAffiliation: many })).toBeNull();
    const holed: unknown[] = [];
    holed[1] = "student@fak-a.invalid";
    expect(homeScopeFromClaims({ ...SUB, eduPersonScopedAffiliation: holed })).toBeNull();
    expect(
      homeScopeFromClaims({ ...SUB, eduPersonScopedAffiliation: [["student@fak-a.invalid"]] }),
    ).toBeNull();
  });

  it("never reads schacHomeOrganization or the home organisation", () => {
    expect(
      homeScopeFromClaims({
        ...SUB,
        schacHomeOrganization: "fak-a.invalid",
        hrEduPersonHomeOrg: "fak-a.invalid",
      }),
    ).toBeNull();
  });

  it("lets userinfo override the ID token, and only for the same subject", () => {
    const idToken = { ...SUB, eduPersonScopedAffiliation: ["student@fak-a.invalid"] };
    expect(
      homeScopeFromClaims(idToken, {
        ...SUB,
        eduPersonScopedAffiliation: ["student@fak-b.invalid"],
      }),
    ).toBe("fak-b.invalid");
    expect(homeScopeFromClaims(idToken, SUB)).toBe("fak-a.invalid");
    expect(
      homeScopeFromClaims(idToken, {
        sub: "sub-other",
        eduPersonScopedAffiliation: ["student@fak-b.invalid"],
      }),
    ).toBeNull();
  });
});
