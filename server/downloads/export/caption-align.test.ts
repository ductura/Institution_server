// The side of the captions: what the faculty states, else that of the table or the picture.
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { FacultyFormat } from "../../domain/index.ts";

import { STATED_ALIGN } from "./caption-align.ts";
import { A4_PAGE, renderDocx, renderOdt, type ExportModel, type PageSetup } from "./index.ts";
import { pageSetupOf } from "./faculty-page.ts";

const PACKAGES = new URL("../../domain/lekta/paketi/", import.meta.url);
type Rule = { ruleId: string; status: string; quote?: string };
const RULES: Rule[] = readdirSync(PACKAGES)
  .filter((name) => name.endsWith(".json"))
  .flatMap((name) => JSON.parse(readFileSync(new URL(name, PACKAGES), "utf8")).pravila as Rule[])
  .filter(({ ruleId, status }) => ruleId.includes("--element-caption") && status === "potvrdeno");

/** The words of the sources, read by hand once; the rest of the quotes state no side. */
const QUOTES: Record<string, (typeof STATED_ALIGN)[string]> = {
  "Naslov tablice piše se iznad tablice, a naslov slike ispod slike uz centralno poravnanje.": {
    figure: "center",
  },
  "Naslov tablice piše se iznad tablice, lijevo poravnanje, a naslov grafikona i slike ispod, uz centrirano poravnanje.":
    { table: "left", figure: "center" },
  "Broj tablice (npr. Tablica 1.) piše se iznad tablice, lijevo poravnano i podebljano.": {
    table: "left",
  },
  "tablice iznad centrirano, a slike ispod centrirano (font 10 pt)": {
    table: "center",
    figure: "center",
  },
  "imaju naziv, Time New Roman, 12, 1,5 proredom, kurziv, sredina (ispod slike u sredini)": {
    figure: "center",
  },
  "imaju naziv, Time New Roman, 12 pt, 1,5 proredom, kurziv, sredina (ispod slike u sredini)": {
    figure: "center",
  },
  "Naslov tablice stavlja se iznad tablice, a naslov slike ispod slike, s početkom na lijevoj margini.":
    { table: "left", figure: "left" },
  "Naslov tablice nalazi se iznad tablice, centriran.": { table: "center" },
  "Naslov tablice piše se iznad tablice, poravnato uz lijevi rub teksta. Naslov slike ili grafa piše se ispod slike ili grafa, centrirano na stranici.":
    { table: "left", figure: "center" },
  "kurziv, sredina (ispod slike u sredini)": { figure: "center" },
  "Naslovi tablica, grafikona i slika: iznad tablice, grafikona ili slike, centrirano na sredinu.":
    {
      table: "center",
      figure: "center",
    },
};
/** These speak of the side of the table or the picture itself, not of its caption. */
const OF_THE_ELEMENT = [
  "Slike treba centrirati, naziv slike piše se ispod slike.",
  "Tablice se također centriraju i opisuju brojem i tekstom iznad tablice.",
  "Slike moraju biti jasne, te se centriraju i opisuju brojem i tekstom ispod slike.",
];

describe("the side of a caption", () => {
  it("is written out for every rule of the packages that states it, and for no other", () => {
    const stated = RULES.filter(({ quote }) => quote !== undefined && Object.hasOwn(QUOTES, quote));
    expect(Object.fromEntries(stated.map(({ ruleId, quote }) => [ruleId, QUOTES[quote!]]))).toEqual(
      STATED_ALIGN,
    );
    const unread = RULES.filter(
      ({ quote = "" }) =>
        /centr|sredin|lijev|desn|poravn|margin|rub/iu.test(quote) &&
        !Object.hasOwn(QUOTES, quote) &&
        !OF_THE_ELEMENT.includes(quote),
    );
    expect(unread).toEqual([]);
  });

  const page = (ruleId: string, status: "verified" | "unverified" = "verified"): PageSetup => {
    const format: FacultyFormat = {
      profileId: ruleId.split("--")[0]!,
      packageVersion: "1",
      font: null,
      size: null,
      spacing: null,
      citationStyle: null,
      titlePageTemplateId: null,
      declarationId: null,
      rules: [{ ruleId, label: "x", category: "format", value: null, status }],
    };
    return pageSetupOf(format);
  };
  type Side = "left" | "center" | "right";
  const model = (align: Side): ExportModel => ({
    title: "Naslov",
    blocks: [
      {
        kind: "table",
        caption: "Tablica 1. Ogled",
        rows: [["a"]],
        header: false,
        stripes: false,
        landscape: false,
        merges: [],
        cellFills: [],
        look: { widthPercent: 50, ...(align === "left" ? {} : { align }) },
        source: "Izvor: tablica",
      },
      {
        kind: "image",
        caption: "Slika 1. Ogled",
        unavailable: "Nema slike.",
        widthPercent: 50,
        align,
        landscape: false,
        source: "Izvor: slika",
      },
    ],
  });
  const cover = { institution: "", unit: "", workType: "", student: "", mentor: "" };
  /** The side of the paragraph of each text, in both files. */
  const sides = (align: Side, setup: PageSetup) => {
    const word = Buffer.from(renderDocx(model(align), cover, setup)).toString("utf8");
    const odt = Buffer.from(renderOdt(model(align), cover, setup)).toString("utf8");
    return ["Tablica 1. Ogled", "Izvor: tablica", "Slika 1. Ogled", "Izvor: slika"].map((text) => {
      const paragraph = word.split(/<w:p>|<\/w:p>/u).find((part) => part.includes(text))!;
      const printed = odt.split("<text:p").find((part) => part.includes(text))!;
      const name = /style-name="(\w+)"/u.exec(printed)![1];
      const style = new RegExp(`style:name="${name}"[^>]*>(.*?)</style:style>`, "u").exec(odt)?.[1];
      const inOdt = /fo:text-align="(\w+)"/u.exec(style ?? "")?.[1] ?? "left";
      const inWord = /<w:jc w:val="(\w+)"/u.exec(paragraph)?.[1] ?? "left";
      expect(inOdt === "end" ? "right" : inOdt, text).toBe(inWord);
      return inWord;
    });
  };

  it.each(["left", "center", "right"] as const)("follows its table or picture: %s", (align) => {
    expect(sides(align, A4_PAGE)).toEqual([align, align, align, align]);
  });

  it("is that of the faculty where it states one", () => {
    expect(sides("right", page("fazos-diplomski--element-caption-rules"))).toEqual(
      ["left", "left"].concat(["center", "center"]),
    );
    expect(sides("right", page("ffst-zavrsni--element-caption-rules-table"))).toEqual(
      ["left", "left"].concat(["right", "right"]),
    );
  });

  it("is not taken from a rule that is not verified", () => {
    expect(page("iv-zavrsni--element-caption-rules", "unverified")).not.toHaveProperty("captions");
  });
});
