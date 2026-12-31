// DAN-1634: the packages here are the ones of a published Lekta release, byte for byte, and
// scripts/lekta-izdanje.ts refuses a release that does not agree with itself. Invented rules only.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import {
  assertNotOlder,
  catalogOf,
  pastRelease,
  readTar,
  ruleReport,
  verifyRelease,
  type ReleaseAssets,
  type ReleaseManifest,
} from "../../../scripts/index.ts";
import { LEKTA_PROFILE_IDS } from "../../../server/domain/settings/index.ts";

const LEKTA = new URL("../../../server/domain/lekta/", import.meta.url);
const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function tarOf(files: Record<string, string>, type = "0"): Buffer {
  const blocks = Object.entries(files).flatMap(([name, text]) => {
    const head = Buffer.alloc(512);
    const body = Buffer.from(text);
    head.write(name, 0);
    head.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    head.write(type, 156);
    head.write("ustar\0", 257);
    return [head, body, Buffer.alloc((512 - (body.length % 512)) % 512)];
  });
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

const pkg = (profil: string, rules: object[] = [], extra: object = {}) =>
  JSON.stringify({
    packageVersion: "3.0.1",
    lektaCommit: COMMIT.slice(0, 12),
    jezik: "hr",
    fakultet: "zzz",
    profil,
    izvori: [{ datoteka: "data/zzz.json", sha256: "a".repeat(64) }],
    pravila: [rule("font", "Izmisljeni Font"), ...rules],
    ...extra,
  });
const rule = (check: string, vrijednost: unknown, status = "potvrdeno") => ({
  id: `zzz--${check}`,
  podrucje: "format",
  opis: `Izmišljeno ${check}`,
  vrijednost,
  status,
  izvor: { datoteka: "data/zzz.json", lokator: check },
});
const VALID = {
  "zzz-zavrsni.json": pkg("zzz-zavrsni"),
  "izjave/zzz.json": JSON.stringify({ packageVersion: "3.0.1", lektaCommit: COMMIT.slice(0, 12) }),
};

function release(
  files: Record<string, string> = VALID,
  change: Partial<ReleaseManifest> = {},
  packed: Record<string, string> = files,
): ReleaseAssets {
  const archive = gzipSync(
    tarOf(Object.fromEntries(Object.entries(packed).map(([n, t]) => [`paketi/${n}`, t]))),
  );
  const names = Object.keys(files);
  const manifest = {
    packageVersion: "3.0.1",
    lektaCommit: COMMIT,
    datoteka: names.length,
    profila: names.filter((n) => !n.includes("/")).length,
    naslovnica: 0,
    izjava: names.filter((n) => n.startsWith("izjave/")).length,
    citatnihStilova: 0,
    datoteke: Object.entries(files).map(([n, t]) => ({ datoteka: n, sha256: sha(t) })),
    preskoceno: [],
    ...change,
  };
  return {
    tag: "v3.0.1",
    commit: COMMIT,
    archive,
    archiveSha256: `${sha(archive)}  paketi.tar.gz\n`,
    manifest: JSON.stringify(manifest),
  };
}

describe("the packages in server/domain/lekta/paketi", () => {
  const manifest = JSON.parse(
    readFileSync(new URL("izdanje.json", LEKTA), "utf8"),
  ) as ReleaseManifest;

  it("are the files of the release, byte for byte: a change by hand is found here", () => {
    const here = readdirSync(new URL("paketi/", LEKTA), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.replaceAll("\\", "/"));
    expect(here.sort()).toEqual(manifest.datoteke.map((f) => f.datoteka).sort());
    const changed = manifest.datoteke.filter(
      (f) => sha(readFileSync(new URL(`paketi/${f.datoteka}`, LEKTA))) !== f.sha256,
    );
    expect(changed.map((f) => f.datoteka)).toEqual([]);
  });

  it("are all of one release", () => {
    expect(manifest.packageVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.lektaCommit).toMatch(/^[0-9a-f]{40}$/);
    for (const { datoteka } of manifest.datoteke) {
      const file = JSON.parse(readFileSync(new URL(`paketi/${datoteka}`, LEKTA), "utf8")) as object;
      expect(file, datoteka).toMatchObject({
        packageVersion: manifest.packageVersion,
        lektaCommit: manifest.lektaCommit.slice(0, 12),
      });
    }
  });
});

describe("verifyRelease", () => {
  it("gives the files of a release that agrees with itself", () => {
    const { files, manifest } = verifyRelease(release());
    expect([...files.keys()]).toEqual(Object.keys(VALID));
    expect(files.get("zzz-zavrsni.json")?.toString()).toBe(VALID["zzz-zavrsni.json"]);
    expect(manifest.lektaCommit).toBe(COMMIT);
  });

  it("adds new faculty profiles once, retaining settings and omitting course and auxiliary files", () => {
    const { files, profileIds } = verifyRelease(
      release({
        ...VALID,
        "trgovacko-pravo.json": pkg("trgovacko-pravo"),
        "radno-socijalno-pravo.json": pkg("radno-socijalno-pravo"),
        "sociologija.json": pkg("sociologija"),
        "fer-zavrsni.json": pkg("fer-zavrsni"),
        "aaa-diplomski.json": pkg("aaa-diplomski"),
      }),
    );
    expect(profileIds).toEqual([...LEKTA_PROFILE_IDS, "aaa-diplomski", "zzz-zavrsni"].sort());
    const after = catalogOf(files, profileIds);
    expect(Object.keys(after).sort()).toEqual(["aaa-diplomski", "fer-zavrsni", "zzz-zavrsni"]);
    const old = pkg("fer-zavrsni", [], { lektaCommit: "f".repeat(12) });
    const before = catalogOf(new Map([["fer-zavrsni.json", Buffer.from(old)]]), LEKTA_PROFILE_IDS);
    expect(pastRelease(before, after).profiles).toMatchObject({
      "aaa-diplomski": null,
      "zzz-zavrsni": null,
    });
  });

  it("checks the profiles outside Croatia but leaves them out, and counts them", () => {
    const abroad = pkg("at-izmisljeno-zavrsni", [], { fakultet: "svijet-at" });
    const all = { ...VALID, "at-izmisljeno-zavrsni.json": abroad };
    const { files, manifest, profileIds } = verifyRelease(release(all));
    expect([...files.keys()]).toEqual(Object.keys(VALID));
    expect(manifest.datoteke.map((f) => f.datoteka)).toEqual(Object.keys(VALID));
    expect(manifest).toMatchObject({ datoteka: 2, profila: 1, izostavljeno: 1 });
    expect(profileIds).not.toContain("at-izmisljeno-zavrsni");
    const changed = { ...all, "at-izmisljeno-zavrsni.json": pkg("at-izmisljeno-zavrsni") };
    expect(() => verifyRelease(release(all, {}, changed))).toThrow(/differs from the manifest/);
  });

  it("refuses an archive that is not the published one", () => {
    const good = release();
    const other = release({ "zzz-zavrsni.json": pkg("zzz-zavrsni") });
    expect(() => verifyRelease({ ...good, archive: other.archive })).toThrow(/SHA-256/);
    expect(() => verifyRelease({ ...good, archiveSha256: "<html>" })).toThrow(/SHA-256 line/);
  });

  it("refuses a manifest of another version or commit than the tag's", () => {
    expect(() => verifyRelease({ ...release(), tag: "v3.0.2" })).toThrow(/the tag is v3\.0\.2/);
    expect(() => verifyRelease({ ...release(), commit: "f".repeat(40) })).toThrow(/of commit/);
  });

  it("refuses a changed, a missing, an unnamed and a misplaced file", () => {
    const changed = { ...VALID, "zzz-zavrsni.json": pkg("zzz-zavrsni", [rule("size", 12)]) };
    expect(() => verifyRelease(release(VALID, {}, changed))).toThrow(/differs from the manifest/);
    expect(() =>
      verifyRelease(release(VALID, {}, { "izjave/zzz.json": VALID["izjave/zzz.json"] })),
    ).toThrow(/not in the archive/);
    expect(() =>
      verifyRelease(release(VALID, {}, { ...VALID, "zzz-novi.json": pkg("zzz-novi") })),
    ).toThrow(/does not name/);
    for (const name of ["../zzz.json", "/zzz.json", "drugo/zzz.json", "zzz.ts"])
      expect(() => verifyRelease(release({ [name]: pkg("zzz") })), name).toThrow(/file name/);
  });

  it("refuses wrong counts, a file of another release and a package that does not parse", () => {
    expect(() => verifyRelease(release(VALID, { profila: 2 }))).toThrow(/counts/);
    const old = pkg("zzz-zavrsni", [], { packageVersion: "3.0.0" });
    expect(() => verifyRelease(release({ "zzz-zavrsni.json": old }))).toThrow(/another release/);
    const invalid = pkg("zzz-zavrsni", [], { pravila: [] });
    expect(() => verifyRelease(release({ "zzz-zavrsni.json": invalid }))).toThrow(/not a valid/);
    expect(() => verifyRelease(release({ "zzz-drugi.json": pkg("zzz-zavrsni") }))).toThrow(
      /not a valid package of its profile/,
    );
  });
});

describe("catalogOf", () => {
  it("reads the served profiles only, so the replaced release can be kept in the history", () => {
    const { files } = verifyRelease(release());
    const after = catalogOf(files, ["zzz-zavrsni"]);
    expect(Object.keys(after)).toEqual(["zzz-zavrsni"]);
    const old = pkg("zzz-zavrsni", [rule("size", 12)], { lektaCommit: "f".repeat(12) });
    const before = catalogOf(new Map([["zzz-zavrsni.json", Buffer.from(old)]]), ["zzz-zavrsni"]);
    expect(pastRelease(before, after)).toMatchObject({
      commit: "f".repeat(12),
      next: COMMIT.slice(0, 12),
      profiles: { "zzz-zavrsni": { old: [{ id: "zzz--size" }] } },
    });
    // A profile the server does not serve is in no catalogue, so not in the history either.
    expect(catalogOf(files, ["zzz-drugi"])).toEqual({});
    const broken = new Map([["zzz.json", Buffer.from("{}")]]);
    expect(() => catalogOf(broken, ["zzz"])).toThrow(/not a valid/);
  });
});

describe("readTar", () => {
  it("refuses a link, a file named twice and an archive cut short", () => {
    expect(() => readTar(tarOf({ "paketi/a.json": "" }, "2"))).toThrow(/type 2/);
    const one = tarOf({ "paketi/a.json": "{}" }).subarray(0, 1024);
    expect(() => readTar(Buffer.concat([one, one]))).toThrow(/twice/);
    expect(() => readTar(one.subarray(0, 512))).toThrow(/cut short/);
  });

  it("reads a name over 100 bytes from its GNU record, for the next file only", () => {
    const name = `paketi/${"a".repeat(120)}.json`;
    const record = tarOf({ "././@LongLink": `${name}\0` }, "L").subarray(0, 1024);
    const short = tarOf({ [name.slice(0, 100)]: "{}" }).subarray(0, 1024);
    const files = readTar(Buffer.concat([record, short, tarOf({ "paketi/b.json": "[]" })]));
    expect([...files].map(([n, body]) => [n, body.toString()])).toEqual([
      [name, "{}"],
      ["paketi/b.json", "[]"],
    ]);
    expect(() => readTar(record)).toThrow(/has no file/);
    expect(() => readTar(Buffer.concat([record, record, short]))).toThrow(/type L/);
    const link = tarOf({ "paketi/c.json": "" }, "2").subarray(0, 512);
    expect(() => readTar(Buffer.concat([record, link]))).toThrow(/type 2/);
    const empty = tarOf({ "././@LongLink": "\0" }, "L").subarray(0, 1024);
    expect(() => readTar(Buffer.concat([empty, short]))).toThrow(/empty long name/);
  });
});

describe("assertNotOlder", () => {
  it("compares numbers, not text, and takes the same release again", () => {
    expect(() => assertNotOlder("2.2.9", "2.2.10")).not.toThrow();
    expect(() => assertNotOlder("2.2.10", "2.2.10")).not.toThrow();
    expect(() => assertNotOlder("2.9.9", "3.0.0")).not.toThrow();
    expect(() => assertNotOlder("2.2.10", "2.2.9")).toThrow(/older/);
    expect(() => assertNotOlder("3.0.0", "2.9.9")).toThrow(/older/);
  });
});

describe("ruleReport", () => {
  const files = (all: Record<string, string>) =>
    new Map(Object.entries(all).map(([n, t]) => [n, Buffer.from(t)]));

  it("names by faculty what was added, removed and changed, and is quiet about the rest", () => {
    const before = files({
      "zzz-a.json": pkg("zzz-a", [rule("size", 12), rule("spacing", 1.5), rule("old", 1)]),
      "zzz-c.json": pkg("zzz-c"),
      "izjave/zzz.json": "{}",
    });
    const after = files({
      "zzz-a.json": pkg("zzz-a", [
        rule("size", 11),
        rule("spacing", 1.5, "nepotvrdeno"),
        rule("new", 1),
        rule("draft", 1, "nepotvrdeno"),
      ]),
      "zzz-b.json": pkg("zzz-b"),
    });
    expect(ruleReport(before, after)).toBe(
      "### zzz\n\n" +
        "- zzz-a: **vrijednost**: Izmišljeno size: 12 → 11; " +
        "**status**: Izmišljeno spacing: potvrđeno → nepotvrđeno; uklonjeno: Izmišljeno old; " +
        "+ Izmišljeno new; + Izmišljeno draft (nepotvrđeno)\n" +
        "- zzz-b: novi profil\n- zzz-c: profil uklonjen\n",
    );
    expect(ruleReport(before, before)).toBe("Nijedno pravilo nije promijenjeno.\n");
  });
});
