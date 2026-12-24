import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { buildNaslovnica, inRange, readTemplates, sha256Of } from "../../../scripts/index.ts";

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

const COMMIT = "0123456789abcdef";
const DIR = new URL("../../../server/domain/lekta/paketi/naslovnice/", import.meta.url);

// Invented institutions: unit "mmm" (before r), "ttt" (official, one source), "zzz" (derived).
function fakeLekta() {
  const dir = mkdtempSync(join(tmpdir(), "lekta-nas-"));
  mkdirSync(join(dir, "data/title-pages"), { recursive: true });
  mkdirSync(join(dir, "data/sources/ttt"), { recursive: true });
  writeFileSync(join(dir, "data/sources/ttt/ttt-upute.pdf"), Buffer.from([37, 80, 68, 70, 13, 0]));
  const element = (role: string) => ({
    role,
    required: false,
    elementProvenance: "thesis-consensus",
    group: 0,
    font: "Arial",
    sizePt: 12,
    quote: "ne smije u paket",
  });
  const templates = [
    { id: "mmm-final", unitId: "mmm", level: "final", name: "Izmisljeni M", status: "verified" },
    {
      id: "ttt-graduate",
      unitId: "ttt",
      level: "graduate",
      name: "Izmisljeni T",
      status: "verified",
      marginsCm: { top: 2.5 },
      provenance: {
        status: "official",
        sourceIds: ["ttt-upute", "ttt-nema"],
        sourceUrl: "https://example.invalid/x",
        sourceNote: "ne smije u paket",
        quote: "ne smije u paket",
        sourcePage: null,
      },
      elements: [element("faculty"), element("title")],
    },
    {
      id: "zzz",
      unitId: "zzz",
      name: "Izmisljeni Z",
      status: "draft",
      provenance: { status: "derived" },
      elements: [element("author")],
    },
  ].map((t) => ({ provenance: { status: "derived" }, elements: [], ...t }));
  writeFileSync(join(dir, "data/title-pages/templates.json"), JSON.stringify(templates));
  return dir;
}

describe("lekta-naslovnice generator", () => {
  const dir = fakeLekta();
  const all = readTemplates(dir);

  it("selects only unit ids from r to z", () => {
    expect(inRange(all, "r", "z").map((t) => t.id)).toEqual(["ttt-graduate", "zzz"]);
  });

  it("keeps field descriptions and sources as references, never quotes or notes", () => {
    const t = all.find((x) => x.id === "ttt-graduate");
    if (!t) throw new Error("fixture");
    const pkg = buildNaslovnica(dir, COMMIT, t);
    expect(pkg.polja.map((p) => p.role)).toEqual(["faculty", "title"]);
    expect(JSON.stringify(pkg)).not.toContain("ne smije u paket");
    expect(pkg.vrstaRada).toBe("diplomski");
    expect(pkg.lektaCommit).toBe("0123456789ab");
    expect(pkg.izvori.map((s) => s.datoteka)).toEqual([
      "data/title-pages/templates.json",
      "data/sources/ttt/ttt-upute.pdf",
    ]);
    expect(pkg.izvori[1]?.sha256).toBe(sha256Of(join(dir, "data/sources/ttt/ttt-upute.pdf")));
    expect(pkg.nedostajuciIzvori).toEqual(["ttt-nema"]);
  });

  it("maps status and a missing level without inventing values", () => {
    const t = all.find((x) => x.id === "zzz");
    if (!t) throw new Error("fixture");
    const pkg = buildNaslovnica(dir, COMMIT, t);
    expect(pkg.status).toBe("nepotvrdeno");
    expect(pkg).not.toHaveProperty("vrstaRada");
    expect(pkg).not.toHaveProperty("nedostajuciIzvori");
  });
});

describe("shipped title-page descriptions", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".json"));
  const items = files.map((f) => ({
    f,
    v: JSON.parse(readFileSync(new URL(f, DIR), "utf8")) as {
      id: string;
      fakultet: string;
      lektaCommit: string;
      polja: { role: string }[];
      izvori: { datoteka: string; sha256: string }[];
    },
  }));

  it("covers every template of every unit, one file each, at one pinned commit", () => {
    expect(items.length).toBe(RELEASE.naslovnica);
    for (const { f, v } of items) {
      expect(f).toBe(`${v.id}.json`);
      expect(v.lektaCommit).toBe(RELEASE.lektaCommit.slice(0, 12));
    }
  });

  it("every description has fields and sha256-pinned sources", () => {
    for (const { v } of items) {
      expect(v.polja.length, v.id).toBeGreaterThan(0);
      expect(v.izvori[0]?.datoteka).toBe("data/title-pages/templates.json");
      for (const s of v.izvori) expect(s.sha256, s.datoteka).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
