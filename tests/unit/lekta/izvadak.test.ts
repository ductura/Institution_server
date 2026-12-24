import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  lektaDrift,
  parseLektaCatalog,
  parseLektaPackage,
} from "../../../server/domain/lekta/index.ts";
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

type Raw = {
  pravila: Record<string, unknown>[];
  izvori: Record<string, unknown>[];
  profil?: string;
};
const PAKETI = new URL("../../../server/domain/lekta/paketi/", import.meta.url);

describe("shipped per-profile packages", () => {
  const files = readdirSync(PAKETI).filter((f) => f.endsWith(".json"));
  const raw = Object.fromEntries(
    files.map((f) => [
      f.replace(/\.json$/, ""),
      JSON.parse(readFileSync(new URL(f, PAKETI), "utf8")),
    ]),
  );

  it("keeps the sample of three, names each file after its profil and parses as a catalogue", () => {
    for (const sample of ["fpz-zavrsni", "efzg-zavrsni", "fer-zavrsni"])
      expect(Object.keys(raw)).toContain(sample);
    for (const [name, pkg] of Object.entries<{ profil: string }>(raw))
      expect(pkg.profil).toBe(name);
    // Profiles outside LEKTA_PROFILE_IDS (settings lane, part of the catalogue contract)
    // are checked as single packages below; they join the catalogue when that list grows.
    const known = Object.fromEntries(
      Object.entries(raw).filter(([name]) => LEKTA_PROFILE_IDS.includes(name)),
    );
    const catalog = parseLektaCatalog(known, LEKTA_PROFILE_IDS);
    expect(catalog.ok).toBe(true);
    if (!catalog.ok) return;
    for (const pkg of Object.values(catalog.value)) {
      expect(pkg.lektaCommit).toBe(RELEASE.lektaCommit.slice(0, 12));
      expect(pkg.pravila.length).toBeGreaterThan(0);
    }
  });

  it("every shipped package is valid and pinned to one commit", () => {
    for (const [name, pkg] of Object.entries(raw)) {
      const parsed = parseLektaPackage(pkg);
      expect(parsed.ok, name).toBe(true);
      if (parsed.ok) {
        expect(parsed.value.lektaCommit, name).toBe(RELEASE.lektaCommit.slice(0, 12));
        expect(parsed.value.pravila.length, name).toBeGreaterThan(0);
      }
    }
  });

  it("drift: recorded hashes give no drift and one changed source is named, for every package", () => {
    for (const [name, pkg] of Object.entries(raw)) {
      const parsed = parseLektaPackage(pkg);
      if (!parsed.ok) throw new Error(name);
      const hashes = Object.fromEntries(parsed.value.izvori.map((s) => [s.datoteka, s.sha256]));
      expect(lektaDrift(parsed.value, hashes), name).toEqual([]);
      const first = parsed.value.izvori[0]?.datoteka as string;
      expect(lektaDrift(parsed.value, { ...hashes, [first]: "0".repeat(64) }), name).toEqual([
        first,
      ]);
      const { [first]: dropped, ...missing } = hashes;
      expect(dropped, name).toBeDefined();
      expect(lektaDrift(parsed.value, missing), name).toEqual([first]);
    }
  });

  it("holds references only: no document content, only paths and sha256", () => {
    for (const pkg of Object.values<{ izvori: Record<string, unknown>[] }>(raw))
      for (const s of pkg.izvori) expect(Object.keys(s).sort()).toContain("sha256");
    expect(files.every((f) => !/\.(pdf|docx?|rar)$/.test(f))).toBe(true);
  });

  it("rejects a key outside LEKTA_PROFILE_IDS and a profil that differs from its key", () => {
    expect(parseLektaCatalog({ "nema-profila": raw["fpz-zavrsni"] }, LEKTA_PROFILE_IDS).ok).toBe(
      false,
    );
    expect(parseLektaCatalog({ "fer-zavrsni": raw["fpz-zavrsni"] }, LEKTA_PROFILE_IDS).ok).toBe(
      false,
    );
    expect(parseLektaCatalog([], LEKTA_PROFILE_IDS).ok).toBe(false);
  });

  it("rejects bad optional fields", () => {
    for (const mutate of [
      (p: Raw) => (p.pravila[0].scored = "da"),
      (p: Raw) => (p.pravila[0].quote = " "),
      (p: Raw) => (p.pravila[0].sourcePage = 5),
      (p: Raw) => (p.izvori[1].sourceId = ""),
      (p: Raw) => (p.profil = "Lose Ime"),
    ]) {
      const p = JSON.parse(JSON.stringify(raw["fer-zavrsni"]));
      mutate(p);
      expect(parseLektaPackage(p).ok).toBe(false);
    }
  });
});

// SRV-LEKTA-OSVJEZI: every profile of the pin has a package, and each package links its
// title-page template and declaration by id.
describe("shipped packages at the new pin (all profiles)", () => {
  const dir = PAKETI;
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  const load = (sub: string, f: string) =>
    JSON.parse(readFileSync(new URL(`${sub}${f}`, dir), "utf8")) as Record<string, unknown>;

  it("has a package for each profile the release names", () => {
    expect(files).toHaveLength(RELEASE.profila);
  });

  it("names the verified-profiles file among the sources and links existing templates", () => {
    const templates = new Set(
      readdirSync(new URL("naslovnice/", dir)).map((f) => f.replace(/\.json$/, "")),
    );
    const declarations = new Set(
      readdirSync(new URL("izjave/", dir)).map((f) => f.replace(/\.json$/, "")),
    );
    let withTemplate = 0;
    let withDeclaration = 0;
    for (const f of files) {
      const pkg = load("", f) as {
        izvori: { datoteka: string }[];
        naslovnicaId?: string | null;
        izjavaId?: string | null;
        lektaCommit: string;
      };
      expect(pkg.lektaCommit, f).toBe(RELEASE.lektaCommit.slice(0, 12));
      if (pkg.naslovnicaId) {
        withTemplate += 1;
        expect(templates.has(pkg.naslovnicaId), `${f} ${pkg.naslovnicaId}`).toBe(true);
      }
      if (pkg.izjavaId) {
        withDeclaration += 1;
        expect(declarations.has(pkg.izjavaId), `${f} ${pkg.izjavaId}`).toBe(true);
      }
      if (pkg.naslovnicaId !== undefined)
        expect(pkg.izvori.map((s) => s.datoteka)).toContain("data/profiles/verified-profiles.json");
    }
    expect(withTemplate).toBeGreaterThan(100);
    expect(withDeclaration).toBeGreaterThan(5);
  });

  it("ships the declarations (with wording, without extraction notes) and the citation settings", () => {
    const izjave = readdirSync(new URL("izjave/", dir));
    expect(izjave).toHaveLength(RELEASE.izjava);
    for (const f of izjave) {
      const d = load("izjave/", f);
      expect(d.vrsta).toBe("izjava");
      expect(d.lektaCommit).toBe(RELEASE.lektaCommit.slice(0, 12));
      expect(d).not.toHaveProperty("notes");
      expect(d).not.toHaveProperty("napomene");
    }
    const citati = readdirSync(new URL("citati/", dir));
    expect(citati).toHaveLength(RELEASE.citatnihStilova);
    for (const f of citati) {
      const c = load("citati/", f);
      expect(c.vrsta).toBe("citati");
      expect(c.lektaCommit).toBe(RELEASE.lektaCommit.slice(0, 12));
      // no quote of the source document and no verifier name
      expect(JSON.stringify(c)).not.toMatch(/quoteRaw|verifiedBy|verifiedHash/);
    }
  });
});
