import { describe, expect, it } from "vitest";

import { MAX_IMPORT_RAW_BYTES } from "../../contracts/index.ts";

import {
  ceilingImportSizeLimit,
  checkImportSize,
  IMPORT_SIZE_CEILINGS,
  IMPORT_SIZE_SETTING_FORMAT,
  IMPORT_SIZE_SETTING_MAX_VALUE,
  IMPORT_SIZE_SETTING_NONE,
  readImportSizeSetting,
  resolveImportSizeLimit,
} from "./policy.ts";

const MIB = 1024 * 1024;
/** Work types are snake_case keys of the file; built here so the naming rule holds. */
const types = (...entries: [string, number][]) => Object.fromEntries(entries);

/** An invented faculty: essays lower, a master's thesis (the project work) above the ceiling. */
const SETTING = {
  format: IMPORT_SIZE_SETTING_FORMAT,
  document: {
    defaultBytes: 1 * MIB,
    byWorkType: types(["essay", 512 * 1024], ["master_thesis", 32 * MIB]),
  },
  image: { defaultBytes: null, byWorkType: types(["seminar_paper", 2 * MIB]) },
};

describe("readImportSizeSetting", () => {
  it("reads a valid setting", () => {
    const setting = readImportSizeSetting(SETTING);
    expect(setting.document.defaultBytes).toBe(MIB);
    expect(setting.document.byWorkType).toEqual(
      types(["essay", 512 * 1024], ["master_thesis", 32 * MIB]),
    );
    expect(setting.image).toEqual({
      defaultBytes: null,
      byWorkType: types(["seminar_paper", 2 * MIB]),
    });
  });

  it.each([
    ["null", null],
    ["an array", [SETTING]],
    ["another format", { ...SETTING, format: "ductura-faculty-import-limits-v2" }],
    ["a missing kind", { format: SETTING.format, document: SETTING.document }],
    ["an extra key", { ...SETTING, video: SETTING.image }],
    [
      "an unknown work type",
      { ...SETTING, image: { defaultBytes: null, byWorkType: { project: 1 } } },
    ],
    ["zero", { ...SETTING, image: { defaultBytes: 0, byWorkType: {} } }],
    ["a fraction", { ...SETTING, image: { defaultBytes: 1.5, byWorkType: {} } }],
    ["a string", { ...SETTING, image: { defaultBytes: "2097152", byWorkType: {} } }],
    [
      "a value above 64 MiB",
      { ...SETTING, image: { defaultBytes: IMPORT_SIZE_SETTING_MAX_VALUE + 1, byWorkType: {} } },
    ],
    ["a missing byWorkType", { ...SETTING, image: { defaultBytes: null } }],
    ["a class instance", Object.assign(Object.create({ inherited: true }) as object, SETTING)],
  ])("sets nothing for %s", (_name, value) => {
    expect(readImportSizeSetting(value)).toBe(IMPORT_SIZE_SETTING_NONE);
  });

  it("takes exactly 64 MiB, the largest value a faculty may write", () => {
    const value = {
      ...SETTING,
      image: { defaultBytes: IMPORT_SIZE_SETTING_MAX_VALUE, byWorkType: {} },
    };
    expect(readImportSizeSetting(value).image.defaultBytes).toBe(IMPORT_SIZE_SETTING_MAX_VALUE);
  });
});

describe("resolveImportSizeLimit", () => {
  const setting = readImportSizeSetting(SETTING);

  it("the ceilings are those of the contract and the database", () => {
    expect(IMPORT_SIZE_CEILINGS).toEqual({ document: MAX_IMPORT_RAW_BYTES, image: 5 * MIB });
    expect(ceilingImportSizeLimit("document")).toMatchObject({
      maxBytes: MAX_IMPORT_RAW_BYTES,
      source: "ceiling",
      configuredBytes: null,
      capped: false,
    });
  });

  it("nothing configured is the ceiling, as before the setting existed", () => {
    for (const kind of ["document", "image"] as const) {
      const limit = resolveImportSizeLimit(IMPORT_SIZE_SETTING_NONE, kind, "essay");
      expect(limit.maxBytes).toBe(IMPORT_SIZE_CEILINGS[kind]);
    }
  });

  it("the work type's value before the faculty's default", () => {
    expect(resolveImportSizeLimit(setting, "document", "essay")).toMatchObject({
      maxBytes: 512 * 1024,
      source: "work_type",
    });
    expect(resolveImportSizeLimit(setting, "document", "seminar_paper")).toMatchObject({
      maxBytes: MIB,
      source: "faculty",
    });
  });

  it("an unknown or missing work type takes the faculty's default", () => {
    expect(resolveImportSizeLimit(setting, "document", "project").maxBytes).toBe(MIB);
    expect(resolveImportSizeLimit(setting, "document", null).maxBytes).toBe(MIB);
    expect(resolveImportSizeLimit(setting, "image", null).source).toBe("ceiling");
  });

  it("a value above the ceiling holds at the ceiling and is reported, never cut silently", () => {
    const limit = resolveImportSizeLimit(setting, "document", "master_thesis");
    expect(limit).toEqual({
      kind: "document",
      maxBytes: MAX_IMPORT_RAW_BYTES,
      ceilingBytes: MAX_IMPORT_RAW_BYTES,
      configuredBytes: 32 * MIB,
      source: "work_type",
      capped: true,
    });
  });
});

describe("checkImportSize at the edge of the limit", () => {
  const setting = readImportSizeSetting(SETTING);
  const cases = [
    resolveImportSizeLimit(setting, "document", "essay"),
    resolveImportSizeLimit(setting, "document", "bachelor_thesis"),
    resolveImportSizeLimit(setting, "document", "master_thesis"),
    resolveImportSizeLimit(setting, "image", "seminar_paper"),
    ceilingImportSizeLimit("image"),
  ];

  it.each(cases)("exactly $maxBytes bytes ($source) passes, one more is refused", (limit) => {
    expect(checkImportSize(limit.maxBytes, limit)).toEqual({ ok: true });
    expect(checkImportSize(limit.maxBytes - 1, limit)).toEqual({ ok: true });
    expect(checkImportSize(limit.maxBytes + 1, limit)).toEqual({
      ok: false,
      code: "FILE_TOO_LARGE",
      byteLength: limit.maxBytes + 1,
      maxBytes: limit.maxBytes,
    });
  });
});
