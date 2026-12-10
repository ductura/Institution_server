import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  IMPORT_SOURCES_FORMAT,
  IMPORT_SOURCES_MAX_BYTES,
  institutionImportSourcesOf,
  parseImportSources,
  readInstitutionImportSources,
} from "./index.ts";

const valid = (faculty: string, google = true, microsoft = false) => ({
  format: IMPORT_SOURCES_FORMAT,
  version: 1,
  faculty,
  sources: { google, microsoft },
});

describe("the institution's switch per import source", () => {
  it("is off without a setting, for no institution and for an unknown one", () => {
    const none = institutionImportSourcesOf(new Map());
    expect(none.isOn("izmisljeni-fakultet", "google")).toBe(false);
    expect(none.isOn(null, "microsoft")).toBe(false);
  });

  it("turns on exactly the sources the setting names", () => {
    const parsed = parseImportSources(valid("izmisljeni-fakultet"), "izmisljeni-fakultet");
    const switches = institutionImportSourcesOf(new Map([["izmisljeni-fakultet", parsed!]]));
    expect(switches.isOn("izmisljeni-fakultet", "google")).toBe(true);
    expect(switches.isOn("izmisljeni-fakultet", "microsoft")).toBe(false);
    expect(switches.isOn("drugi-fakultet", "google")).toBe(false);
  });

  it("refuses anything that is not exactly the shape", () => {
    const f = "izmisljeni-fakultet";
    const bad: unknown[] = [
      null,
      [],
      { ...valid(f), extra: 1 },
      { ...valid(f), format: "x" },
      { ...valid(f), version: 0 },
      valid("drugi-fakultet"),
      { ...valid(f), sources: { google: true } },
      { ...valid(f), sources: { google: "da", microsoft: false } },
      { ...valid(f), sources: { google: true, microsoft: false, dropbox: true } },
    ];
    for (const value of bad) expect(parseImportSources(value, f)).toBeNull();
  });

  it("treats a file over the size bound as no setting", () => {
    const root = mkdtempSync(join(tmpdir(), "import-sources-big-"));
    try {
      mkdirSync(join(root, "a-fakultet"));
      const big = { ...valid("a-fakultet"), pad: "x".repeat(IMPORT_SOURCES_MAX_BYTES) };
      writeFileSync(join(root, "a-fakultet", "import-sources.json"), JSON.stringify(big));
      expect(readInstitutionImportSources(root).isOn("a-fakultet", "google")).toBe(false);
      writeFileSync(
        join(root, "a-fakultet", "import-sources.json"),
        JSON.stringify(valid("a-fakultet")),
      );
      expect(readInstitutionImportSources(root).isOn("a-fakultet", "google")).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  describe("read from the configuration directory", () => {
    let root = "";
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it("reads valid files, and a missing directory, bad JSON or other faculty's file is off", () => {
      root = mkdtempSync(join(tmpdir(), "import-sources-"));
      for (const slug of ["a-fakultet", "b-fakultet", "c-fakultet"]) mkdirSync(join(root, slug));
      writeFileSync(
        join(root, "a-fakultet", "import-sources.json"),
        JSON.stringify(valid("a-fakultet")),
      );
      writeFileSync(join(root, "b-fakultet", "import-sources.json"), "{ nije json");
      writeFileSync(
        join(root, "c-fakultet", "import-sources.json"),
        JSON.stringify(valid("a-fakultet")),
      );
      const switches = readInstitutionImportSources(root);
      expect(switches.isOn("a-fakultet", "google")).toBe(true);
      expect(switches.isOn("b-fakultet", "google")).toBe(false);
      expect(switches.isOn("c-fakultet", "google")).toBe(false);
      expect(readInstitutionImportSources(join(root, "nema")).isOn("a-fakultet", "google")).toBe(
        false,
      );
    });
  });
});
