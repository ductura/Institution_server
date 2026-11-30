// The institution's switch of the autotyper flag: off unless exactly on.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  AUTOTYPER_SETTING_FORMAT,
  AUTOTYPER_SETTING_OFF,
  readAutotyperSetting,
  readAutotyperSettingFile,
} from "./index.ts";

const ON = { format: AUTOTYPER_SETTING_FORMAT, enabled: true };

describe("readAutotyperSetting", () => {
  it("is on only for exactly the on object", () => {
    expect(readAutotyperSetting(ON)).toEqual({ enabled: true });
  });

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["an array", [ON]],
    ["off", { ...ON, enabled: false }],
    ["a truthy string", { ...ON, enabled: "true" }],
    ["another format", { ...ON, format: "ductura-faculty-autotyper-flag-v2" }],
    ["an extra key", { ...ON, threshold: 1 }],
    ["a missing key", { enabled: true }],
  ])("is off for %s", (_name, value) => {
    expect(readAutotyperSetting(value)).toBe(AUTOTYPER_SETTING_OFF);
  });
});

describe("readAutotyperSettingFile", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });
  const write = (slug: string, text: string) => {
    root ??= mkdtempSync(join(tmpdir(), "autotyper-setting-"));
    mkdirSync(join(root, slug), { recursive: true });
    writeFileSync(join(root, slug, "autotyper-flag.json"), text);
    return root;
  };

  it("reads an on file", () => {
    const dir = write("izmisljeni-fakultet", JSON.stringify(ON));
    expect(readAutotyperSettingFile(dir, "izmisljeni-fakultet").enabled).toBe(true);
  });

  it("is off for a missing file, a missing or bad slug, broken JSON and an oversized file", () => {
    const dir = write("izmisljeni-fakultet", "{not json");
    expect(readAutotyperSettingFile(dir, "izmisljeni-fakultet").enabled).toBe(false);
    expect(readAutotyperSettingFile(dir, "drugi-fakultet").enabled).toBe(false);
    expect(readAutotyperSettingFile(dir, null).enabled).toBe(false);
    expect(readAutotyperSettingFile(dir, "../izmisljeni-fakultet").enabled).toBe(false);
    write("veliki-fakultet", JSON.stringify({ ...ON, pad: "x".repeat(2048) }));
    expect(readAutotyperSettingFile(dir, "veliki-fakultet").enabled).toBe(false);
  });

  it("is off for every faculty in the repository (default off; only the owner's PR turns it on)", () => {
    for (const slug of ["demo-fakultet", "demo-fakultet-b", "fpzg"]) {
      expect(readAutotyperSettingFile("config/faculties", slug).enabled).toBe(false);
    }
  });
});
