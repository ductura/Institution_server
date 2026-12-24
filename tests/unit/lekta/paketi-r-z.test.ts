import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseLektaCatalog } from "../../../server/domain/lekta/index.ts";
import { LEKTA_PROFILE_IDS } from "../../../server/domain/settings/index.ts";

// The release the packages were taken from; izdanje.test.ts checks every file against it.
const RELEASE = JSON.parse(
  readFileSync(new URL("../../../server/domain/lekta/izdanje.json", import.meta.url), "utf8"),
) as {
  lektaCommit: string;
  profila: number;
  naslovnica: number;
  izjava: number;
  citatnihStilova: number;
};

const PAKETI = new URL("../../../server/domain/lekta/paketi/", import.meta.url);
// Profiles of institution folders r..z that are in LEKTA_PROFILE_IDS and whose sources resolve.
const EXPECTED =
  `agr-diplomski rgnf-diplomski rgnf-zavrsni sfzg-diplomski simet-zavrsni sumfak-diplomski
sumfak-zavrsni ttf-diplomski ttf-dizajn-diplomski ttf-dizajn-zavrsni ttf-zavrsni ufzg-diplomski
ufzg-zavrsni vef-diplomski`.split(/\s+/);
// Their drafts cite a source id that the source registry resolves since the pin 272ea0f90c42
// (the older pin looked a source up by file name and left these profiles out).
const NOW_PRESENT = [
  "sfzg-doktorski",
  "ttf-doktorski",
  "ufzg-doktorski",
  "vef-doktorski",
  "vef-specijalisticki",
];

describe("rule packages of institutions r..z", () => {
  const files = readdirSync(PAKETI).filter((f) => f.endsWith(".json"));
  const raw = Object.fromEntries(
    files.map((f) => [
      f.replace(/\.json$/, ""),
      JSON.parse(readFileSync(new URL(f, PAKETI), "utf8")),
    ]),
  );

  it("are present, valid and pinned to one commit", () => {
    // Profiles outside LEKTA_PROFILE_IDS are checked as single packages elsewhere.
    const known = Object.fromEntries(
      Object.entries(raw).filter(([name]) => LEKTA_PROFILE_IDS.includes(name)),
    );
    const catalog = parseLektaCatalog(known, LEKTA_PROFILE_IDS);
    expect(catalog.ok).toBe(true);
    if (!catalog.ok) return;
    for (const id of EXPECTED) {
      expect(catalog.value[id], id).toBeDefined();
      expect(catalog.value[id]?.lektaCommit).toBe(RELEASE.lektaCommit.slice(0, 12));
      expect(catalog.value[id]?.pravila.length, id).toBeGreaterThan(0);
    }
  });

  it("include the profiles the older pin left out, each with a resolved source", () => {
    for (const id of NOW_PRESENT) {
      expect(raw[id], id).toBeDefined();
      expect(raw[id].izvori.length, id).toBeGreaterThan(1);
    }
  });
});
