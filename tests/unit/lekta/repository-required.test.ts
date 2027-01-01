import { describe, expect, it } from "vitest";

import {
  LEKTA_CATALOG,
  lektaRulesOf,
  REPOSITORY_REQUIRED_MAX,
  REPOSITORY_REQUIRED_TEXT_MAX,
  repositoryRequiredOf,
  type LektaRule,
} from "../../../server/domain/index.ts";

const of = (id: string) => repositoryRequiredOf(lektaRulesOf(id)!);
const short = (id: string) =>
  of(id).map(({ field, languages, min, max, unit }) => [field, languages.join(), min, max, unit]);
const rule = (checkId: string, vrijednost: unknown, more: Partial<LektaRule> = {}): LektaRule => ({
  id: `izmisljen--${checkId}`,
  podrucje: "sazetak",
  opis: "Izmišljeno pravilo",
  vrijednost,
  status: "potvrdeno",
  izvor: { datoteka: "data/sources/izmisljen/izmisljene-upute.txt", lokator: "Članak 1." },
  checkId,
  ...more,
});
const ofRules = (...pravila: LektaRule[]) =>
  repositoryRequiredOf({ packageVersion: "1.0.0", pravila });

describe("what a faculty asks of the repository details (ED-NOV-02-SRV)", () => {
  it("reads the length of the abstract in words, one entry per language", () => {
    expect(short("fdmz-diplomski")).toEqual([
      ["abstracts", "hr", null, 250, "words"],
      ["abstracts", "en", null, 350, "words"],
      ["keywords", "hr,en", 3, 7, "items"],
    ]);
  });

  it("reads the length in characters, with both ends", () => {
    expect(short("efri-diplomski")[0]).toEqual(["abstracts", "hr", 1000, 1800, "characters"]);
  });

  it("joins the bounds and the languages that separate rules give", () => {
    expect(short("rgnf-diplomski").slice(0, 2)).toEqual([
      ["abstracts", "hr", null, 2500, "characters"],
      ["abstracts", "en", null, 2500, "characters"],
    ]);
    // One rule bounds the Croatian abstract, the other asks for both languages.
    expect(short("erf-diplomski").slice(0, 2)).toEqual([
      ["abstracts", "hr", null, 2500, "characters"],
      ["abstracts", "en", null, null, "words"],
    ]);
  });

  it("names both languages when no length is given", () => {
    expect(short("alu-doktorski")[0]).toEqual(["abstracts", "hr,en", null, null, "words"]);
  });

  it("carries the words of the rule, its place and whether it only recommends", () => {
    expect(ofRules(rule("keywords", { max: 5 }, { modality: "recommendation" }))).toEqual([
      {
        field: "keywords",
        languages: [],
        min: null,
        max: 5,
        unit: "items",
        recommended: true,
        text: "Izmišljeno pravilo",
        source: { title: "izmisljene-upute", locator: "Članak 1." },
      },
    ]);
    // The name of the check is no place in a document.
    expect(of("alu-doktorski")[0]!.source.locator).toBeNull();
  });

  it.each([
    ["hr", ["hr"]],
    ["hr+en", ["hr", "en"]],
    ["hr+foreign", ["hr"]],
    ["work", []],
  ])("keeps the language of the keywords (%s) without a number", (value, languages) => {
    expect(ofRules(rule("keyword-languages", value))).toMatchObject([
      { field: "keywords", languages, min: null, max: null },
    ]);
  });

  it("says nothing from an unconfirmed rule, an unknown value or no rule", () => {
    expect(ofRules(rule("keywords", { max: 5 }, { status: "nepotvrdeno" }))).toEqual([]);
    expect(
      ofRules(
        rule("keywords", { max: -1, min: "3" }),
        rule("keyword-languages", "constructor"),
        rule("abstract-length", null),
      ),
    ).toEqual([]);
    expect(ofRules()).toEqual([]);
  });

  it("loses no confirmed rule of any profile and stays within the bounds", () => {
    for (const id of Object.keys(LEKTA_CATALOG)) {
      const required = of(id);
      const asked = new Set(
        lektaRulesOf(id)!
          .pravila.filter((r) => r.status === "potvrdeno")
          .map((r) => r.checkId),
      );
      expect(
        required.some((r) => r.field === "abstracts"),
        id,
      ).toBe(asked.has("abstract-length"));
      expect(
        required.some((r) => r.field === "keywords"),
        id,
      ).toBe(asked.has("keywords") || asked.has("keyword-languages"));
      expect(required.length).toBeLessThanOrEqual(REPOSITORY_REQUIRED_MAX);
      for (const { text, source } of required)
        for (const said of [text, source.title, source.locator ?? "–"]) {
          expect(said, id).not.toBe("");
          expect([...said].length, id).toBeLessThan(REPOSITORY_REQUIRED_TEXT_MAX);
        }
    }
  });
});
