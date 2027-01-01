// FAK-4-SRV: the citation style of a work comes from its faculty by itself; where Lekta has none, none
// is named, and a style without a confirmed source says so. The invented faculties show each rule of
// the choice; the profiles of Lekta show that the real data give what their guidelines say.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { CITATION_SPECS, CITATION_SPECS_DIR, citationSpecsOf } from "../../../scripts/index.ts";
import { WorkCitationStyle } from "../../../server/contracts/index.ts";
import {
  LEKTA_CATALOG,
  LEKTA_CITATION_SPECS,
  lektaCitationStyleOf,
  lektaRulesOf,
  PRINTED_STYLE_IDS,
  workCitationStyleOf,
  type LektaCitationSpec,
  type LektaRule,
} from "../../../server/domain/index.ts";

const NONE = { id: null, family: null, confirmed: false };
const rule = (vrijednost: unknown, status = "potvrdeno") =>
  ({ checkId: "citation-style", vrijednost, status }) as unknown as LektaRule;
const spec = (id: string, style: string, inText: string | null = null): LektaCitationSpec => ({
  id,
  faculty: "alfa",
  style,
  outcome: inText === null ? "style-pin" : "custom-spec",
  inText,
});
const styleOf = (pravila: LektaRule[], specs: LektaCitationSpec[]) =>
  lektaCitationStyleOf({ profileId: "alfa-diplomski", rules: { pravila } }, () => "alfa", specs);
const ofProfile = (profileId: string) => {
  const rules = lektaRulesOf(profileId);
  if (rules === null) throw new Error(profileId);
  return lektaCitationStyleOf({ profileId, rules });
};

describe("lektaCitationStyleOf", () => {
  it("lists every specification in paketi/citati (node scripts/lekta-katalog.ts)", () => {
    expect(JSON.parse(readFileSync(CITATION_SPECS, "utf8"))).toEqual(
      citationSpecsOf(CITATION_SPECS_DIR),
    );
    expect(LEKTA_CITATION_SPECS.length).toBeGreaterThan(70);
  });

  it("names every style so that the contract takes it", () => {
    for (const { id } of LEKTA_CITATION_SPECS)
      expect(`hr:${id}`).toMatch(
        new RegExp(WorkCitationStyle.properties.id.anyOf[0].pattern!, "u"),
      );
  });

  it("takes the only style of the faculty, confirmed, also beside an unconfirmed rule", () => {
    const own = [spec("alfa", "alfa", "author-year")];
    const found = { id: "hr:alfa", family: "apa", confirmed: true };
    for (const rules of [[], [rule("custom", "nepotvrdeno")], [rule("harvard", "nepotvrdeno")]])
      expect(styleOf(rules, own)).toEqual(found);
  });

  it("lets the rule of the profile decide between several, and says when it is not confirmed", () => {
    const two = [spec("alfa-a", "apa7"), spec("alfa-v", "vancouver")];
    expect(styleOf([rule("vancouver")], two)).toEqual({
      id: "hr:alfa-v",
      family: "vancouver",
      confirmed: true,
    });
    expect(styleOf([rule("vancouver", "nepotvrdeno")], two)).toEqual({
      id: "hr:alfa-v",
      family: "vancouver",
      confirmed: false,
    });
    expect(styleOf([], two)).toEqual(NONE);
    expect(styleOf([rule("custom")], two)).toEqual(NONE);
  });

  it("leaves a specification that cites in another way aside", () => {
    const own = [spec("alfa", "alfa", "author-year")];
    expect(styleOf([rule("vancouver")], own)).toEqual({
      id: null,
      family: "vancouver",
      confirmed: true,
    });
    expect(styleOf([rule("chicago-notes")], own)).toEqual({
      id: null,
      family: "fusnote",
      confirmed: false,
    });
  });

  it("takes a confirmed rule before one that is not, and none of two that disagree", () => {
    expect(styleOf([rule("ieee", "nepotvrdeno"), rule("apa7")], [])).toEqual({
      id: null,
      family: "apa",
      confirmed: true,
    });
    expect(styleOf([rule("ieee"), rule("apa7")], [])).toEqual(NONE);
  });

  it("names no style where Lekta has none, never FPZG", () => {
    for (const value of [null, ["apa", "chicago"], "custom", "nepoznat"])
      expect(styleOf([rule(value)], [])).toEqual(NONE);
    expect(styleOf([], [])).toEqual(NONE);
    expect(lektaCitationStyleOf(null)).toEqual(NONE);
    expect(ofProfile("adu-dramaturgija-diplomski")).toEqual(NONE);
  });

  it.each([
    ["fpzg-nacionalna-sigurnost-diplomski", "hr:fpzg", "fpzg", true],
    ["ffzg-filozofija-diplomski", "hr:ffzg-filoz-fusnote", "fusnote", true],
    ["ffzg-psihologija-diplomski", "hr:ffzg-apa7", "apa", true],
    ["ffzg-pedagogija-graduate", "hr:ffzg-apa7", "apa", false],
    ["ffzg-skandinavistika-seminarski", null, null, false],
    ["unin-tehnicki-diplomski", "hr:unin-vancouver", "vancouver", true],
    ["unin-drustveni-diplomski", "hr:unin-harvard", "apa", true],
    ["unidu-povijest-zavrsni", "hr:unidu-povijest-fusnote", "fusnote", true],
    // The department of tourism has two, and nothing says which.
    ["unizd-turizam-diplomski", null, null, false],
    // The guidelines of the geographers are not those of the mathematicians.
    ["pmf-geografija-diplomski", "hr:pmf", "apa", true],
    ["pmf-matematika-graduate", null, null, false],
    // The rule of the profile says another style than the faculty's specification.
    ["efst-specijalisticki", null, "apa", true],
    ["pravo-integrirani-diplomski", "hr:pravo", "fusnote", true],
    ["pravo-socijalna-politika-diplomski", null, "apa", false],
    ["mef-doktorski", null, "vancouver", false],
    ["ftrr-diplomski", null, "apa", false],
  ])("%s: %s, %s, confirmed %s", (profileId, id, family, confirmed) => {
    expect(ofProfile(profileId)).toEqual({ id, family, confirmed });
  });

  it("answers for every profile with a style of its own faculty that we can print", () => {
    for (const [profileId, pkg] of Object.entries(LEKTA_CATALOG)) {
      const { id, family, confirmed } = ofProfile(profileId);
      if (family === null)
        expect({ profileId, id, confirmed }).toEqual({ profileId, id: null, confirmed: false });
      else expect(PRINTED_STYLE_IDS).toContain(family);
      if (id !== null)
        expect(LEKTA_CITATION_SPECS.find((s) => `hr:${s.id}` === id)?.faculty).toBe(pkg.fakultet);
    }
  });
});

describe("workCitationStyleOf", () => {
  const rules = lektaRulesOf("ffzg-filozofija-diplomski")!;
  const inForce = { profileId: "ffzg-filozofija-diplomski", rules };
  it("puts what the template or the setting names before the style of the faculty", () => {
    expect(workCitationStyleOf("ieee", inForce, null)).toEqual({
      id: null,
      family: "ieee",
      confirmed: true,
    });
    expect(workCitationStyleOf(null, inForce, null).id).toBe("hr:ffzg-filoz-fusnote");
  });

  const ofStudent = { id: null, family: "chicago", confirmed: false };
  const profile = (profileId: string) => ({ profileId, rules: lektaRulesOf(profileId)! });
  it("takes the student's choice only where no confirmed source names a style", () => {
    expect(workCitationStyleOf(null, null, "chicago")).toEqual(ofStudent);
    for (const open of ["adu-dramaturgija-diplomski", "ffzg-pedagogija-graduate", "mef-doktorski"])
      expect(workCitationStyleOf(null, profile(open), "chicago"), open).toEqual(ofStudent);
    expect(workCitationStyleOf(null, inForce, "chicago").id).toBe("hr:ffzg-filoz-fusnote");
    expect(workCitationStyleOf("ieee", null, "chicago")).toMatchObject({ family: "ieee" });
    expect(workCitationStyleOf("unknown", null, "chicago")).toEqual(NONE);
  });
});
