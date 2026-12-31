// LEKTA-PRAVILA-PRI-PREDAJI (DAN-1671; attack plan Ductus#2082, 8 and 16 to 18): the rules of every
// release the server has served can be read back exactly. The first part guards the files in the
// repository; the rest runs over invented releases.
import { describe, expect, it } from "vitest";

import { pastRelease, rulesFingerprint } from "../../../scripts/index.ts";
import {
  LEKTA_CATALOG,
  LEKTA_FIRST_RELEASE,
  LEKTA_HISTORY,
  LEKTA_RELEASE,
  lektaPackageOf,
  lektaRulesFrom,
  lektaRulesOf,
  type LektaCatalog,
  type LektaPackage,
  type LektaRule,
} from "../../../server/domain/index.ts";

describe("the history in the repository", () => {
  it("holds one release in paketi/, which every submission records", () => {
    const commits = new Set(Object.values(LEKTA_CATALOG).map((pkg) => pkg.lektaCommit));
    expect([...commits]).toEqual([LEKTA_RELEASE]);
    expect(LEKTA_RELEASE).toMatch(/^[0-9a-f]{12}$/);
  });

  it("leads from the first release to the one in paketi/ without a gap", () => {
    const chain = [...LEKTA_HISTORY.map((entry) => entry.commit), LEKTA_RELEASE];
    expect(chain[0]).toBe(LEKTA_FIRST_RELEASE);
    expect(LEKTA_HISTORY.map((entry) => entry.next)).toEqual(chain.slice(1));
    expect(new Set(chain).size).toBe(chain.length);
  });

  it("gives back every release as it was when it was replaced", () => {
    for (const { commit, sha256, profiles } of LEKTA_HISTORY) {
      const ids = new Set([
        ...Object.keys(LEKTA_CATALOG),
        ...LEKTA_HISTORY.flatMap((entry) => Object.keys(entry.profiles)),
        ...Object.keys(profiles),
      ]);
      const release = Object.fromEntries([...ids].map((id) => [id, lektaRulesOf(id, commit)]));
      expect(rulesFingerprint(release), commit).toBe(sha256);
    }
  });

  it("serves the package itself for the current release, and nothing for a release it never had", () => {
    const [profile] = Object.keys(LEKTA_CATALOG);
    expect(lektaRulesOf(profile ?? "")).toBe(lektaPackageOf(profile ?? ""));
    expect(lektaRulesOf(null, "ffffffffffff")).toBeNull();
    expect(lektaRulesOf("izmisljeni-profil")).toBeNull();
    expect(lektaRulesOf("__proto__")).toBeNull();
    expect(() => lektaRulesOf(profile ?? "", "ffffffffffff")).toThrow("unknown Lekta release");
  });
});

const rule = (id: string, vrijednost: unknown): LektaRule => ({
  id: `demo--${id}`,
  podrucje: "format",
  opis: id,
  vrijednost,
  status: "potvrdeno",
  izvor: { datoteka: "demo.json", lokator: "/x" },
});
const pkg = (commit: string, pravila: LektaRule[], more: Partial<LektaPackage> = {}) =>
  ({
    packageVersion: "1.0.0",
    lektaCommit: commit,
    jezik: "hr",
    fakultet: "demo",
    izvori: [],
    naslovnicaId: null,
    izjavaId: null,
    pravila,
    ...more,
  }) as LektaPackage;
const [A, B, C] = ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc"] as const;

// Three releases: a rule changes and changes back, one goes and returns elsewhere in the list, one
// is added; a profile is new, one goes, one never changes.
const releases: LektaCatalog[] = [
  {
    stalan: pkg(A, [rule("font", "Demo")]),
    mijena: pkg(A, [rule("prored", 1), rule("rub", 2), rule("font", ["X", "Y"])]),
    odlazi: pkg(A, [rule("font", "Demo")], { naslovnicaId: "demo-naslovnica" }),
  },
  {
    stalan: pkg(B, [rule("font", "Demo")]),
    mijena: pkg(B, [rule("prored", 1.5), rule("novo", 7), rule("font", ["X", "Y"])], {
      izjavaId: "demo-izjava",
    }),
    odlazi: pkg(B, [rule("font", "Demo")], { naslovnicaId: "demo-naslovnica" }),
    nov: pkg(B, [rule("font", "Demo")]),
  },
  {
    stalan: pkg(C, [rule("font", "Demo")]),
    mijena: pkg(C, [rule("font", ["X", "Y"]), rule("rub", 2), rule("prored", 1)]),
    nov: pkg(C, [rule("font", "Drugi")]),
  },
];
const [first, second, third] = releases as [LektaCatalog, LektaCatalog, LektaCatalog];
const history = [pastRelease(first, second), pastRelease(second, third)];

describe("releases one after another", () => {
  const { current, rulesOf } = lektaRulesFrom(third, history);

  it("reads every profile of every release as it was, in the same order", () => {
    expect(current).toBe(C);
    for (const [commit, catalog] of [
      [A, first] as const,
      [B, second] as const,
      [C, third] as const,
    ])
      for (const id of ["stalan", "mijena", "odlazi", "nov"]) {
        const was = catalog[id];
        const read = rulesOf(id, commit);
        expect(read?.pravila, `${commit} ${id}`).toEqual(was?.pravila);
        expect(read?.naslovnicaId, `${commit} ${id}`).toBe(was?.naslovnicaId);
        expect(read?.izjavaId, `${commit} ${id}`).toBe(was?.izjavaId);
      }
  });

  it("writes only what changed", () => {
    expect(Object.keys(history[0]?.profiles ?? {}).sort()).toEqual(["mijena", "nov"]);
    expect(history[0]?.profiles.nov).toBeNull();
    expect(history[0]?.profiles.mijena?.added).toEqual(["demo--novo"]);
    expect(history[0]?.profiles.mijena?.old?.map((r) => r.id)).toEqual([
      "demo--prored",
      "demo--rub",
    ]);
  });

  it("writes a document kept in another format once, and reads its old path back", () => {
    const from = (path: string, id: string, vrijednost: unknown = 1): LektaRule => ({
      ...rule(id, vrijednost),
      izvor: { datoteka: `data/sources/demo/${path}`, lokator: "str. 1" },
    });
    const before: LektaCatalog = {
      stalan: pkg(A, [from("upute.pdf", "font"), from("upute.pdf", "prored")]),
      mijena: pkg(A, [from("upute.pdf", "font"), from("predlozak.docx", "rub", 2)]),
      // Two documents became one path, and one rule moved to another document: neither is a new format.
      dvojak: pkg(A, [
        from("oba.pdf", "font"),
        from("oba.docx", "prored"),
        from("stari.pdf", "rub"),
      ]),
    };
    const after: LektaCatalog = {
      stalan: pkg(B, [from("upute.txt", "font"), from("upute.txt", "prored")]),
      mijena: pkg(B, [from("upute.txt", "font"), from("predlozak.txt", "rub", 3)]),
      dvojak: pkg(B, [from("oba.txt", "font"), from("oba.txt", "prored"), from("novi.txt", "rub")]),
    };
    const entry = pastRelease(before, after);
    expect(entry.documents).toEqual({
      "data/sources/demo/predlozak.txt": "data/sources/demo/predlozak.docx",
      "data/sources/demo/upute.txt": "data/sources/demo/upute.pdf",
    });
    expect(Object.keys(entry.profiles).sort()).toEqual(["dvojak", "mijena"]);
    expect(entry.profiles.mijena?.old).toEqual([from("predlozak.docx", "rub", 2)]);
    const read = lektaRulesFrom(after, [entry]).rulesOf;
    for (const id of Object.keys(before)) {
      expect(read(id, A)?.pravila, id).toEqual(before[id]?.pravila);
      expect(read(id, B)?.pravila, id).toEqual(after[id]?.pravila);
    }
  });

  it("writes no profile for a release that changed no rule", () => {
    const again = Object.fromEntries(
      Object.entries(third).map(([id, p]) => [
        id,
        { ...p, lektaCommit: A, packageVersion: "1.0.1" },
      ]),
    );
    expect(pastRelease(third, again).profiles).toEqual({});
    expect(() => pastRelease(third, third)).toThrow("the same release");
  });

  it("no longer matches the fingerprint once an entry was changed by hand", () => {
    const entry = structuredClone(history[1]);
    const changed = entry?.profiles.mijena?.old?.find((r) => r.id === "demo--prored");
    if (entry === undefined || changed === undefined) throw new Error("fixture");
    changed.vrijednost = 3;
    const read = lektaRulesFrom(third, [entry]).rulesOf;
    const ids = ["stalan", "mijena", "odlazi", "nov"];
    expect(rulesFingerprint(Object.fromEntries(ids.map((id) => [id, read(id, B)])))).not.toBe(
      entry.sha256,
    );
  });
});
