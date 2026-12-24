import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildForProfile,
  draftEntries,
  linkedId,
  sha256Of,
  lektaStatus as status,
} from "../../../scripts/index.ts";
import {
  lektaDrift,
  parseLektaCatalog,
  parseLektaPackage,
  ruleById,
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
const COMMIT = "0123456789abcdef";

// Invented institution "zzz": one draft file in each Lekta shape, two source documents.
function fakeLekta(sourceBody = "izmisljeni izvor\r\n") {
  const dir = mkdtempSync(join(tmpdir(), "lekta-"));
  mkdirSync(join(dir, "data/profiles/zzz/drafts"), { recursive: true });
  mkdirSync(join(dir, "data/sources/zzz"), { recursive: true });
  writeFileSync(join(dir, "data/sources/zzz/zzz-upute.txt"), sourceBody);
  writeFileSync(
    join(dir, "data/sources/zzz/zzz-binarni.pdf"),
    Buffer.from([37, 80, 68, 70, 13, 0]),
  );
  const entry = (ruleId: string, extra: object) => ({
    ruleId,
    checkId: ruleId.split("--")[1],
    value: [12],
    category: "format",
    label: "Izmisljeno pravilo",
    ...extra,
  });
  const entries = [
    entry("zzz-zavrsni--font-size", {
      status: "verified",
      scored: true,
      modality: "directive",
      sourceId: "zzz-upute",
      sourcePage: "str. 1",
      quote: "citat",
    }),
    entry("zzz-zavrsni--margins", { status: "advisory", sourceId: "zzz-binarni" }),
    entry("zzz-zavrsni--no-source", { status: "draft" }),
  ];
  writeFileSync(
    join(dir, "data/profiles/zzz/drafts/zzz.json"),
    JSON.stringify({ profiles: { "zzz-zavrsni": entries }, rules: [{ ruleId: "NE-CITAJ" }] }),
  );
  writeFileSync(
    join(dir, "data/profiles/zzz/drafts/zzz-dok.json"),
    JSON.stringify({ profileId: "zzz-doktorski", entries: [entry("zzz-doktorski--x", {})] }),
  );
  return dir;
}

describe("lekta-izvadak generator", () => {
  it("builds a valid package from entries, never from the rules aggregate", () => {
    const pkg = buildForProfile(fakeLekta(), COMMIT, "zzz-zavrsni");
    expect(JSON.stringify(pkg)).not.toContain("NE-CITAJ");
    const parsed = parseLektaPackage(pkg);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.lektaCommit).toBe(COMMIT.slice(0, 12));
    expect(parsed.value.pravila).toHaveLength(3);
    const font = ruleById(parsed.value, "zzz-zavrsni--font-size");
    expect(font).toMatchObject({
      status: "potvrdeno",
      scored: true,
      modality: "directive",
      checkId: "font-size",
      quote: "citat",
      sourceId: "zzz-upute",
      sourcePage: "str. 1",
      vrijednost: [12],
    });
    expect(ruleById(parsed.value, "zzz-zavrsni--margins")?.status).toBe("nepotvrdeno");
    expect(ruleById(parsed.value, "zzz-zavrsni--margins")?.sourcePage).toBeNull();
  });

  it("a rule without a source cites the draft file; sources are references only", () => {
    const pkg = buildForProfile(fakeLekta(), COMMIT, "zzz-zavrsni");
    expect((pkg.pravila[2] as { izvor: unknown }).izvor).toEqual({
      datoteka: "data/profiles/zzz/drafts/zzz.json",
      lokator: "no-source",
    });
    expect(pkg.izvori.map((s: { datoteka: string }) => s.datoteka)).toEqual([
      "data/profiles/zzz/drafts/zzz.json",
      "data/sources/zzz/zzz-upute.txt",
      "data/sources/zzz/zzz-binarni.pdf",
    ]);
    expect(JSON.stringify(pkg)).not.toContain("izmisljeni izvor");
  });

  it("reads both draft shapes", () => {
    expect(Object.keys(draftEntries({ profiles: { a: [], b: [] } }))).toEqual(["a", "b"]);
    expect(Object.keys(draftEntries({ profileId: "c", entries: [] }))).toEqual(["c"]);
    expect(() => draftEntries({})).toThrow();
    const pkg = buildForProfile(fakeLekta(), COMMIT, "zzz-doktorski");
    expect(pkg.pravila).toHaveLength(1);
  });

  it("maps only verified to potvrdeno", () => {
    expect(["verified", "advisory", "draft", undefined].map(status)).toEqual([
      "potvrdeno",
      "nepotvrdeno",
      "nepotvrdeno",
      "nepotvrdeno",
    ]);
  });

  it("fails loudly for an unknown profile or an unresolvable source", () => {
    expect(() => buildForProfile(fakeLekta(), COMMIT, "zzz-nema")).toThrow(/no draft/);
    const dir = fakeLekta();
    writeFileSync(
      join(dir, "data/profiles/zzz/drafts/zzz-lose.json"),
      JSON.stringify({
        profileId: "zzz-lose",
        entries: [{ ruleId: "zzz-lose--a", checkId: "a", sourceId: "nema-izvora" }],
      }),
    );
    expect(() => buildForProfile(dir, COMMIT, "zzz-lose")).toThrow(/nema-izvora/);
  });
});

describe("drift detection without network", () => {
  const hashes = (dir: string, pkg: { izvori: { datoteka: string }[] }) =>
    Object.fromEntries(pkg.izvori.map((s) => [s.datoteka, sha256Of(join(dir, s.datoteka))]));

  it("a fresh checkout has no drift, a changed source is named", () => {
    const dir = fakeLekta();
    const pkg = parseLektaPackage(buildForProfile(dir, COMMIT, "zzz-zavrsni"));
    if (!pkg.ok) throw new Error("invalid");
    expect(lektaDrift(pkg.value, hashes(dir, pkg.value))).toEqual([]);
    writeFileSync(join(dir, "data/sources/zzz/zzz-upute.txt"), "promijenjeno");
    expect(lektaDrift(pkg.value, hashes(dir, pkg.value))).toEqual([
      "data/sources/zzz/zzz-upute.txt",
    ]);
    const missing = hashes(dir, pkg.value);
    delete missing["data/sources/zzz/zzz-binarni.pdf"];
    expect(lektaDrift(pkg.value, missing)).toContain("data/sources/zzz/zzz-binarni.pdf");
  });

  it("text hashes ignore CR, binary hashes do not", () => {
    const a = fakeLekta("a\r\nb\r\n");
    const b = fakeLekta("a\nb\n");
    expect(sha256Of(join(a, "data/sources/zzz/zzz-upute.txt"))).toBe(
      sha256Of(join(b, "data/sources/zzz/zzz-upute.txt")),
    );
    writeFileSync(join(b, "data/sources/zzz/zzz-binarni.pdf"), Buffer.from([37, 80, 68, 70, 13]));
    expect(sha256Of(join(a, "data/sources/zzz/zzz-binarni.pdf"))).not.toBe(
      sha256Of(join(b, "data/sources/zzz/zzz-binarni.pdf")),
    );
  });
});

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

describe("linkedId", () => {
  const list = [
    { id: "a-final", unitId: "a", level: "final" },
    { id: "a-any", unitId: "a", level: null },
    { id: "b-final", unitId: "b", level: "final" },
    { id: "c-1", unitId: "c", level: "final" },
    { id: "c-2", unitId: "c", level: "final" },
  ];
  it("takes the level of the work type, then the unit-wide entry, else null", () => {
    expect(linkedId(list, "a", ["final"])).toBe("a-final");
    expect(linkedId(list, "a", ["graduate"])).toBe("a-any");
    expect(linkedId(list, "b", ["graduate"])).toBeNull();
    expect(linkedId(list, "zz", ["final"])).toBeNull();
    expect(linkedId(list, "c", ["final"])).toBeNull();
  });
});
