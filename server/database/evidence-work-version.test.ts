// SRV-7F: the version of a work is named by the hash of its revision 0
// (docs/contracts/document-schema-v3.md §6 and §7). The hashes are the
// written hex of the contracts, never recomputed here. Every identifier is
// invented.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  REVISION_ZERO_V4_JCS,
  REVISION_ZERO_V4_SHA256,
  REVISION_ZERO_V5_JCS,
  REVISION_ZERO_V5_SHA256,
  sheetDigest,
  sheetRevisionZeroDocument,
} from "../domain/index.ts";

import {
  readWorkVersion,
  schemaVersionOfRevisionZero,
  SHEET_REVISION_ZERO_SHA256,
} from "./evidence-work-version.ts";
import type { ActorTransaction } from "./with-actor.ts";

const V1 = "a102ced8a59b446a86c135c8d87d3ddf9f889e4ac93bcbc1857cd7c2c73ad14b";
const V2 = "8f8aa5047daa07e8d68f4952aa70ab3c671eccdf6191bfaf6dcba591735f2618";
const V3 = "b6d1831785f40ae90b5a44a70d28b401913eecd347f02961f14874734fcd9141";
// KR-V4-SRV: written hex of docs/contracts/document-schema-v4.md §10.
const V4 = "52da86d9b1344b46cf3028d3cf891bbc78a70a860b4c4e481c792a77b66557d5";
// ED-OGL-POPISI-SRV-2: written hex of docs/contracts/document-schema-v5.md §10.
const V5 = "f13ed1c53be800bd11a7d111e386241e95aa31220a9b62d9a5d967899d360cba";
// SRV-V14-SHEET-COMMIT: written hex of the spreadsheet revision 0 (sha256sum).
const SHEET = "70f7ffa27faf9f771316120c2b2f94e351aed32af3b94177d4c85ff56b0066e4";

const tx = (rows: Record<string, unknown>[]) => {
  const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
  const t: ActorTransaction = {
    async query(text, values) {
      seen.push({ text, values });
      return { rows: rows as never[], rowCount: rows.length };
    },
  };
  return { t, seen };
};

describe("schemaVersionOfRevisionZero", () => {
  it("names v1, v2, v3 and v4 by the hex their contracts write", () => {
    expect(schemaVersionOfRevisionZero(V1)).toBe(1);
    expect(schemaVersionOfRevisionZero(V2)).toBe(2);
    expect(schemaVersionOfRevisionZero(V3)).toBe(3);
    expect(schemaVersionOfRevisionZero(V4)).toBe(4);
    expect(schemaVersionOfRevisionZero(V5)).toBe(5);
  });

  it("ties the written v5 hex to the domain's v5 revision 0", () => {
    expect(REVISION_ZERO_V5_SHA256).toBe(V5);
    expect(createHash("sha256").update(REVISION_ZERO_V5_JCS, "utf8").digest("hex")).toBe(V5);
  });

  it("ties the written v4 hex to the domain's v4 revision 0", () => {
    expect(REVISION_ZERO_V4_SHA256).toBe(V4);
    expect(createHash("sha256").update(REVISION_ZERO_V4_JCS, "utf8").digest("hex")).toBe(V4);
  });

  it.each([
    "a".repeat(64),
    V3.toUpperCase(),
    V4.toUpperCase(),
    V5.toUpperCase(),
    ` ${V3}`,
    "__proto__",
    "toString",
    "",
    null,
    undefined,
    3,
  ])("%s names no version", (value) => {
    expect(schemaVersionOfRevisionZero(value)).toBeNull();
  });
});

describe("readWorkVersion", () => {
  it("reads revision 0 of the given document, with the document id as a parameter", async () => {
    const { t, seen } = tx([{ content_hash: V3 }]);
    expect(await readWorkVersion(t, "dokument-izmisljeni-7f")).toEqual({
      schemaVersion: 3,
      revisionZeroHash: V3,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.text).toContain("evidence.document_revision");
    expect(seen[0]?.text).toMatch(/revision = 0/);
    expect(seen[0]?.values).toEqual(["dokument-izmisljeni-7f"]);
  });

  it("reads a v5 work (ED-OGL-POPISI-SRV-2)", async () => {
    expect(await readWorkVersion(tx([{ content_hash: V5 }]).t, "dokument-izmisljeni-v5")).toEqual({
      schemaVersion: 5,
      revisionZeroHash: V5,
    });
  });

  it.each([
    ["no row", []],
    ["two rows", [{ content_hash: V2 }, { content_hash: V2 }]],
    ["an unknown hash", [{ content_hash: "c".repeat(64) }]],
    ["no hash", [{}]],
  ])("%s is no version", async (_name, rows) => {
    expect(await readWorkVersion(tx(rows).t, "dokument-izmisljeni-7f")).toBeNull();
  });
});

describe("readWorkVersion of a spreadsheet work (SRV-V14-SHEET-COMMIT)", () => {
  it("knows the spreadsheet revision 0 of the sheet domain", () => {
    expect(SHEET_REVISION_ZERO_SHA256).toBe(SHEET);
    expect(sheetDigest(sheetRevisionZeroDocument())).toBe(SHEET);
  });

  it("names the spreadsheet model version for the spreadsheet revision 0", async () => {
    const { t, seen } = tx([{ content_hash: SHEET }]);
    expect(await readWorkVersion(t, "dokument-izmisljeni-tablica", "spreadsheet")).toEqual({
      schemaVersion: sheetRevisionZeroDocument().schemaVersion,
      revisionZeroHash: SHEET,
    });
    expect(seen[0]?.values).toEqual(["dokument-izmisljeni-tablica"]);
  });

  it.each([
    ["a text revision 0 on a spreadsheet work", "spreadsheet", V1],
    ["a v3 revision 0 on a spreadsheet work", "spreadsheet", V3],
    ["a v4 revision 0 on a spreadsheet work", "spreadsheet", V4],
    ["a v4 revision 0 on a slides work", "slides", V4],
    ["a v5 revision 0 on a spreadsheet work", "spreadsheet", V5],
    ["a v5 revision 0 on a slides work", "slides", V5],
    ["the spreadsheet revision 0 on a text work", "text", SHEET],
    ["an unknown hash on a spreadsheet work", "spreadsheet", "c".repeat(64)],
  ] as const)("%s is no version", async (_name, kind, hash) => {
    const { t } = tx([{ content_hash: hash }]);
    expect(await readWorkVersion(t, "dokument-izmisljeni-tablica", kind)).toBeNull();
  });

  it("is not changed for a text work when no kind is named", async () => {
    expect(schemaVersionOfRevisionZero(SHEET)).toBeNull();
    expect(
      await readWorkVersion(tx([{ content_hash: SHEET }]).t, "dokument-izmisljeni"),
    ).toBeNull();
  });
});
