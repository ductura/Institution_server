import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it, vi } from "vitest";

import {
  MAX_IMPORT_RAW_BYTES,
  ROUTES,
  workAttachmentPost,
  WORK_TEMPLATE_TYPES,
} from "../../contracts/index.ts";
import { WORK_ATTACHMENT_MAX_BYTES } from "../../database/index.ts";
import {
  IMPORT_SIZE_CEILINGS,
  IMPORT_SIZE_SETTING_FORMAT,
  IMPORT_SIZE_SETTING_MAX_BYTES,
  IMPORT_SIZE_SETTING_NONE,
  IMPORT_SIZE_WORK_TYPES,
} from "../../import/index.ts";

import {
  CEILING_IMPORT_SIZE_LIMITER,
  createImportSizeLimiter,
  readImportSizeSettingFile,
} from "./size-limits.ts";

const root = mkdtempSync(join(tmpdir(), "import-limits-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const VALID = {
  format: IMPORT_SIZE_SETTING_FORMAT,
  document: {
    defaultBytes: 1024,
    byWorkType: Object.fromEntries([["master_thesis", 64 * 1024 * 1024]]),
  },
  image: { defaultBytes: 2048, byWorkType: {} },
};

function faculty(slug: string, text: string): string {
  mkdirSync(join(root, slug), { recursive: true });
  writeFileSync(join(root, slug, "import-limits.json"), text);
  return slug;
}

describe("the ceilings match the contract and the database", () => {
  it("document: the B-8 limit of work.imports.post", () => {
    expect(IMPORT_SIZE_CEILINGS.document).toBe(MAX_IMPORT_RAW_BYTES);
    const post = ROUTES.find((route) => route.id === "work.imports.post");
    expect(post?.responses[0]!.body).toMatchObject({
      properties: { rawByteLength: { maximum: IMPORT_SIZE_CEILINGS.document } },
    });
  });

  it("image: the limit of work.attachments.post and of the attachment table", () => {
    expect(IMPORT_SIZE_CEILINGS.image).toBe(WORK_ATTACHMENT_MAX_BYTES);
    expect(workAttachmentPost.request.maxBodyBytes).toBe(
      4 * Math.ceil(IMPORT_SIZE_CEILINGS.image / 3) + 64,
    );
  });

  it("the work types are those of the contract", () => {
    expect([...IMPORT_SIZE_WORK_TYPES]).toEqual([...WORK_TEMPLATE_TYPES]);
  });
});

describe("readImportSizeSettingFile", () => {
  it("reads the faculty's file", () => {
    const setting = readImportSizeSettingFile(root, faculty("fak-a", JSON.stringify(VALID)));
    expect(setting.document.defaultBytes).toBe(1024);
    expect(setting.image.defaultBytes).toBe(2048);
  });

  it.each([
    ["no slug", null],
    ["a bad slug", "../fak-a"],
    ["a missing file", "fak-nema"],
  ])("sets nothing for %s", (_name, slug) => {
    expect(readImportSizeSettingFile(root, slug)).toBe(IMPORT_SIZE_SETTING_NONE);
  });

  it("sets nothing for invalid JSON, an oversized file or a wrong shape", () => {
    expect(readImportSizeSettingFile(root, faculty("fak-b", "{"))).toBe(IMPORT_SIZE_SETTING_NONE);
    const padded = JSON.stringify(VALID).padEnd(IMPORT_SIZE_SETTING_MAX_BYTES + 1, " ");
    expect(readImportSizeSettingFile(root, faculty("fak-c", padded))).toBe(
      IMPORT_SIZE_SETTING_NONE,
    );
    const wrong = JSON.stringify({ ...VALID, format: "x" });
    expect(readImportSizeSettingFile(root, faculty("fak-d", wrong))).toBe(IMPORT_SIZE_SETTING_NONE);
  });
});

describe("the limiter", () => {
  it("without a faculty setting holds the ceilings", async () => {
    expect(await CEILING_IMPORT_SIZE_LIMITER.forDocument("t", "d")).toMatchObject({
      maxBytes: IMPORT_SIZE_CEILINGS.document,
    });
    expect(await CEILING_IMPORT_SIZE_LIMITER.forImage("t", "a")).toMatchObject({
      maxBytes: IMPORT_SIZE_CEILINGS.image,
    });
  });

  it("resolves by the slug and work type the database gives", async () => {
    const context = {
      byDocument: vi.fn(async () => ({
        status: "read" as const,
        slug: "fak-a",
        workType: "master_thesis",
      })),
      byAssignment: vi.fn(async () => ({ status: "read" as const, slug: "fak-a", workType: null })),
    };
    const limiter = createImportSizeLimiter(context, (slug) =>
      readImportSizeSettingFile(root, slug),
    );
    faculty("fak-a", JSON.stringify(VALID));
    expect(await limiter.forDocument("t", "doc")).toMatchObject({
      maxBytes: IMPORT_SIZE_CEILINGS.document,
      configuredBytes: 64 * 1024 * 1024,
      capped: true,
    });
    expect(await limiter.forImage("t", "a")).toMatchObject({ maxBytes: 2048, source: "faculty" });
    expect(context.byDocument).toHaveBeenCalledWith("t", "doc");
  });

  it("is unavailable when the database read fails", async () => {
    const context = {
      byDocument: async () => ({ status: "unavailable" as const }),
      byAssignment: async () => ({ status: "unavailable" as const }),
    };
    const limiter = createImportSizeLimiter(context, () => IMPORT_SIZE_SETTING_NONE);
    expect(await limiter.forDocument("t", "d")).toBe("unavailable");
    expect(await limiter.forImage("t", "a")).toBe("unavailable");
  });
});
