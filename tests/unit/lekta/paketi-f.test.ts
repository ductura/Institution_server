import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LEKTA_PROFILE_IDS } from "../../../server/domain/settings/index.ts";
import { parseLektaPackage } from "../../../server/domain/lekta/index.ts";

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

// SRV-LEKTA-SVI-2: packages for institutions whose Lekta folder starts with "f".
const PROFILI = [
  "fbf-specijalisticki",
  "fer-diplomski",
  "fer-doktorski",
  "ffrz-bakalaureatski",
  "ffrz-diplomski",
  "ffzg-arheologija-graduate",
  "ffzg-etnologija-graduate",
  "ffzg-filozofija-diplomski",
  "ffzg-informacijske-zavrsni",
  "ffzg-kroatistika-graduate",
  "ffzg-lingvistika-diplomski",
  "ffzg-pedagogija-graduate",
  "ffzg-povijest-umjetnosti-diplomski",
  "ffzg-psihologija-diplomski",
  "ffzg-sociologija-diplomski",
  "ffzg-svedski-zavrsni",
  "fhs-diplomski",
  "fhs-zavrsni",
  "fkit-diplomski",
  "fkit-zavrsni",
  "foi-diplomski",
  "foi-zavrsni",
  "fpz-diplomski",
  "fsb-diplomski",
  "fsb-opci-akademski-rad",
  "fsb-zavrsni",
];

describe("f* institution packages", () => {
  const ids = new Set<string>(LEKTA_PROFILE_IDS);
  const load = (p: string) =>
    JSON.parse(
      readFileSync(
        new URL(`../../../server/domain/lekta/paketi/${p}.json`, import.meta.url),
        "utf8",
      ),
    );

  it.each(PROFILI)("%s is a known profile and a valid package pinned to one commit", (p) => {
    expect(ids.has(p)).toBe(true);
    const raw = load(p);
    expect(raw.profil).toBe(p);
    expect(raw.lektaCommit).toBe(RELEASE.lektaCommit.slice(0, 12));
    expect(raw.pravila.length).toBeGreaterThan(0);
    expect(parseLektaPackage(raw).ok).toBe(true);
  });

  it("holds paths and sha256 only, never document files", () => {
    for (const p of PROFILI)
      for (const s of load(p).izvori) {
        expect(s.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(s.datoteka).toMatch(/^data\/(profiles|sources)\//);
      }
  });

  it("scored values are never silently unconfirmed claims without a status", () => {
    for (const p of PROFILI)
      for (const r of load(p).pravila) expect(["potvrdeno", "nepotvrdeno"]).toContain(r.status);
  });
});
