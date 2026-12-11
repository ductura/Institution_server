// SRV-LEKTA-VEZA: what format-rules takes from a Lekta package. Font, size,
// spacing and the citation style only from verified rules; every rule listed
// with its status; every bundled package fits the contract.
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { FormatRules } from "../../../server/contracts/index.ts";
import {
  LEKTA_CATALOG,
  LEKTA_PACKAGE_DATA,
  facultyFormatOf,
  parseLektaPackage,
  type LektaPackage,
} from "../../../server/domain/index.ts";

const SHA = "a".repeat(64);
const rule = (checkId: string, vrijednost: unknown, status = "potvrdeno") => ({
  id: `izmisljen-profil--${checkId}`,
  podrucje: "format",
  opis: `Izmisljeno ${checkId}`,
  vrijednost,
  status,
  izvor: { datoteka: "izmisljen.json", lokator: "1" },
  ruleId: `izmisljen-profil--${checkId}`,
  checkId,
  label: `Izmisljeno ${checkId}`,
  category: "format",
});
function invented(rules: unknown[]): LektaPackage {
  const parsed = parseLektaPackage({
    packageVersion: "2.1.0",
    lektaCommit: "0123456789ab",
    jezik: "hr",
    fakultet: "izmisljen",
    profil: "izmisljen-profil",
    izvori: [{ datoteka: "izmisljen.json", sha256: SHA }],
    pravila: rules,
  });
  if (!parsed.ok) throw new Error("invented package must parse");
  return parsed.value;
}

describe("facultyFormatOf", () => {
  it("takes font, size and spacing of the verified rules", () => {
    const format = facultyFormatOf(
      "izmisljen-profil",
      invented([
        rule("font", ["Izmisljeni Font"]),
        rule("font-size", 12),
        rule("line-spacing", 1.5),
        rule("citation-style", "harvard", "nepotvrdeno"),
      ]),
    );
    expect(format).toMatchObject({
      profileId: "izmisljen-profil",
      packageVersion: "2.1.0",
      font: "Izmisljeni Font",
      size: 12,
      spacing: 1.5,
      // the citation-style rule is unverified
      citationStyle: null,
    });
    expect(format.rules.find((r) => r.ruleId === "izmisljen-profil--citation-style")).toEqual({
      ruleId: "izmisljen-profil--citation-style",
      label: "Izmisljeno citation-style",
      category: "format",
      value: "harvard",
      status: "unverified",
    });
  });

  it("never presents an unverified value as the requirement", () => {
    const format = facultyFormatOf(
      "izmisljen-profil",
      invented([
        rule("font", ["Izmisljeni Font"], "nepotvrdeno"),
        rule("font-size", [12], "nepotvrdeno"),
        rule("line-spacing", 1.15, "nepotvrdeno"),
        rule("citation-style", "apa", "nepotvrdeno"),
      ]),
    );
    expect(format).toMatchObject({ font: null, size: null, spacing: null, citationStyle: null });
    expect(format.rules.map((r) => r.status)).toEqual([
      "unverified",
      "unverified",
      "unverified",
      "unverified",
    ]);
  });

  it("lists every rule of every package in its order, with its status", () => {
    for (const [profile, source] of Object.entries(LEKTA_CATALOG)) {
      const format = facultyFormatOf(profile, source);
      expect(format.rules.map((r) => r.ruleId)).toEqual(
        source.pravila.map((r) => r.ruleId ?? r.id),
      );
      expect(format.rules.map((r) => r.status)).toEqual(
        source.pravila.map((r) => (r.status === "potvrdeno" ? "verified" : "unverified")),
      );
    }
  });

  it("takes the first allowed value and a verified citation style", () => {
    const format = facultyFormatOf(
      "izmisljen-profil",
      invented([
        rule("font", ["Arial", "Calibri"]),
        rule("font-size", [11, 12]),
        rule("line-spacing", 2),
        rule("citation-style", "apa"),
      ]),
    );
    expect(format).toMatchObject({ font: "Arial", size: 11, spacing: 2, citationStyle: "apa" });
  });

  it("leaves out a value outside the bounds and a rule value the contract does not carry", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 6; i += 1) deep = [deep];
    const format = facultyFormatOf(
      "izmisljen-profil",
      invented([
        rule("font-size", 200),
        rule("line-spacing", 0.5),
        rule("citation-style", "Neki Stil"),
        rule("sections", [{ key: "uvod", label: "Uvod", terms: ["uvod"] }]),
        rule("headings", { size: 12, levels: { "1": { bold: true } } }),
        rule("too-deep", deep),
        rule("too-long", "x".repeat(501)),
        rule(
          "too-large",
          Array.from({ length: 50 }, () => "x".repeat(200)),
        ),
        rule("font", 12),
      ]),
    );
    expect(format).toMatchObject({ font: null, size: null, spacing: null, citationStyle: null });
    expect(format.rules.map((r) => r.ruleId.slice("izmisljen-profil--".length))).toEqual([
      "font-size",
      "line-spacing",
      "citation-style",
      "sections",
      "headings",
      "font",
    ]);
    expect(format.rules[3]?.value).toEqual([{ key: "uvod", label: "Uvod", terms: ["uvod"] }]);
  });

  it("keeps a rule whose source states no value (null) and never takes it as the style", () => {
    const format = facultyFormatOf(
      "izmisljen-profil",
      invented([rule("citation-style", null), rule("margins", { top: null, left: 2.5 })]),
    );
    expect(format.citationStyle).toBeNull();
    expect(format.rules.map((r) => r.value)).toEqual([null, { top: null, left: 2.5 }]);
  });

  it("gives an answer the contract accepts for every package file, served or not yet", () => {
    expect(Object.keys(LEKTA_CATALOG).length).toBeGreaterThan(0);
    for (const [profile, raw] of Object.entries(LEKTA_PACKAGE_DATA)) {
      const parsed = parseLektaPackage(raw);
      if (!parsed.ok) throw new Error(`package ${profile} does not parse`);
      const source = parsed.value;
      const format = facultyFormatOf(profile, source);
      const body = {
        wordMin: null,
        wordMax: null,
        minSources: 0,
        requiredSections: [],
        citationStyle: "fpzg",
        font: format.font,
        size: format.size,
        spacing: format.spacing,
        facultyRules: {
          profileId: format.profileId,
          packageVersion: format.packageVersion,
          citationStyle: format.citationStyle,
          rules: format.rules,
        },
      };
      expect([...Value.Errors(FormatRules, body)].map((e) => e.path)).toEqual([]);
      expect(format.rules.length).toBe(source.pravila.length);
    }
  });
});

describe("title-page template and declaration ids (SRV-LEKTA-OSVJEZI)", () => {
  const withLinks = (extra: Record<string, unknown>): LektaPackage => {
    const parsed = parseLektaPackage({
      packageVersion: "2.1.0",
      lektaCommit: "0123456789ab",
      jezik: "hr",
      fakultet: "izmisljen",
      profil: "izmisljen-profil",
      izvori: [{ datoteka: "izmisljen.json", sha256: SHA }],
      pravila: [
        {
          id: "izmisljen-profil--font",
          podrucje: "format",
          opis: "Font",
          vrijednost: "Izmisljeni Font",
          status: "potvrdeno",
          izvor: { datoteka: "izmisljen.json", lokator: "font" },
        },
      ],
      ...extra,
    });
    if (!parsed.ok) throw new Error("must parse");
    return parsed.value;
  };

  it("carries the ids of the package, null without them", () => {
    const format = facultyFormatOf(
      "izmisljen-profil",
      withLinks({ naslovnicaId: "izmisljen-final", izjavaId: "izmisljen-official" }),
    );
    expect(format.titlePageTemplateId).toBe("izmisljen-final");
    expect(format.declarationId).toBe("izmisljen-official");
    const none = facultyFormatOf("izmisljen-profil", withLinks({ naslovnicaId: null }));
    expect([none.titlePageTemplateId, none.declarationId]).toEqual([null, null]);
  });

  it("rejects a package whose id is not a slug", () => {
    expect(parseLektaPackage({ ...JSON.parse("{}"), naslovnicaId: "X Y" }).ok).toBe(false);
    const bad = parseLektaPackage({
      packageVersion: "1.0.0",
      lektaCommit: "0123456789ab",
      jezik: "hr",
      fakultet: "izmisljen",
      izvori: [{ datoteka: "i.json", sha256: SHA }],
      pravila: [
        {
          id: "a--b",
          podrucje: "p",
          opis: "o",
          vrijednost: 1,
          status: "potvrdeno",
          izvor: { datoteka: "i.json", lokator: "l" },
        },
      ],
      izjavaId: "Nije Slug",
    });
    expect(bad.ok).toBe(false);
  });
});
