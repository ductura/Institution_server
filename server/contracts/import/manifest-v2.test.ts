import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import {
  canonicalImportManifestV2,
  checkImportManifestV2,
  ImportManifestV2,
  IMPORT_MANIFEST_SCHEMA_V2,
  IMPORT_OMITTED_KINDS_V2,
  parseImportManifestV2,
  parseImportManifestV2Text,
  type ImportRecomputedV2,
} from "./manifest-v2.ts";
import { parseImportManifestV1 } from "./manifest.ts";

// UVOZ-DOCX-FUSNOTE-SRV (ADR docs/adr/import-manifest-v2.md): the manifest
// v2 against its golden vectors, B3 and the published schema. v1 stays as it
// is: neither reader takes the other's manifest. All data is invented.

type Accepted = {
  name: string;
  manifest: unknown;
  canonical: string;
  byteLength: number;
  manifestSha256: string;
};
type Vectors = {
  vectorSchema: string;
  accepted: Accepted[];
  rejectedBytes: { name: string; text: string; code: string }[];
};

/** The file bytes through JSON.parse; the hashes were computed in Python, outside the code under test. */
function loadVectors(): Vectors {
  const bytes = readFileSync(new URL("./golden-vectors/import-manifest-v2.json", import.meta.url));
  if (bytes.some((byte) => byte > 0x7e || byte === 0x0d))
    throw new Error("import manifest v2 vectors: the file must be ASCII with LF line ends");
  return JSON.parse(bytes.toString("utf8")) as Vectors;
}

const vectors = loadVectors();
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

function docx(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    manifestSchema: IMPORT_MANIFEST_SCHEMA_V2,
    importId: "0b5c2a7e-3f1d-4c8e-9a6b-1d2e3f4a5b6c",
    documentId: "dokument-izmisljeni-uvoz",
    importKind: "file-upload",
    fileFormat: "docx",
    contentSchemaVersion: 4,
    rawSha256: "1".repeat(64),
    rawByteLength: 48213,
    contentSha256: "2".repeat(64),
    traces: [{ traceKind: "comment", count: 2 }],
    omitted: [{ omittedKind: "image", count: 3 }],
    ...overrides,
  };
}
const code = (value: unknown) => {
  const result = parseImportManifestV2(value);
  return result.ok ? "ok" : result.code;
};

describe("import manifest v2: golden vectors", () => {
  it("has the vector schema and five accepted manifests", () => {
    expect(vectors.vectorSchema).toBe("ductus-golden-vectors-v1");
    expect(vectors.accepted.map((v) => v.name)).toEqual([
      "docx-upload-with-omitted",
      "docx-upload-nothing-omitted",
      "docx-cloud-version",
      "pdf-upload-with-comment",
      "odt-upload",
    ]);
  });

  for (const vector of vectors.accepted) {
    it(`${vector.name}: parses, has the recorded JCS text, length and manifestSha256`, () => {
      const parsed = parseImportManifestV2(vector.manifest);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(canonicalImportManifestV2(parsed.manifest)).toBe(vector.canonical);
      expect(new TextEncoder().encode(vector.canonical).byteLength).toBe(vector.byteLength);
      expect(sha256(vector.canonical)).toBe(vector.manifestSha256);
      expect(parseImportManifestV2Text(vector.canonical)).toEqual(parsed);
      expect(Value.Check(ImportManifestV2, vector.manifest)).toBe(true);
      // A v2 manifest is never read as v1.
      expect(parseImportManifestV1(vector.manifest).ok).toBe(false);
    });
  }

  for (const vector of vectors.rejectedBytes) {
    it(`${vector.name}: bytes are refused with ${vector.code}, never rewritten`, () => {
      expect(parseImportManifestV2Text(vector.text)).toEqual({ ok: false, code: vector.code });
    });
  }
});

describe("import manifest v2: closed shape", () => {
  it.each([
    ["accepted docx", docx(), "ok"],
    // ED-POB-120-SRV: the preview with lists hashes document v5. An ODT is read into it too, with what it left out.
    ["docx read as document v5", docx({ contentSchemaVersion: 5 }), "ok"],
    ["docx read as document v3", docx({ contentSchemaVersion: 3 }), "MANIFEST_INVALID"],
    ...(["pdf", "odt"] as const).flatMap((fileFormat) =>
      ([2, 5] as const).map((contentSchemaVersion): [string, unknown, string] => {
        const value = docx({ fileFormat, contentSchemaVersion });
        delete value.omitted;
        const expected = contentSchemaVersion === 2 ? "ok" : "MANIFEST_INVALID";
        return [`${fileFormat} as document v${contentSchemaVersion}`, value, expected];
      }),
    ),
    ["odt v5 with what it left out", docx({ fileFormat: "odt", contentSchemaVersion: 5 }), "ok"],
    [
      "odt v2 with omitted",
      docx({ fileFormat: "odt", contentSchemaVersion: 2 }),
      "MANIFEST_INVALID",
    ],
    ["odt read as document v4", docx({ fileFormat: "odt" }), "MANIFEST_INVALID"],
    [
      "odt v5 from the cloud",
      docx({ fileFormat: "odt", contentSchemaVersion: 5, importKind: "cloud-version" }),
      "MANIFEST_INVALID",
    ],
    ["unknown key", docx({ author: "Lorem Autor" }), "MANIFEST_INVALID"],
    ["file name inside", docx({ fileName: "seminar.docx" }), "MANIFEST_INVALID"],
    ["savedAt on an upload", docx({ savedAt: "2026-11-30T08:15:00.000Z" }), "MANIFEST_INVALID"],
    [
      "savedAt not a whole minute",
      docx({ importKind: "cloud-version", savedAt: "2026-11-30T08:15:30.000Z" }),
      "MANIFEST_INVALID",
    ],
    [
      "duplicate omitted kind",
      docx({
        omitted: [
          { omittedKind: "image", count: 1 },
          { omittedKind: "image", count: 1 },
        ],
      }),
      "MANIFEST_INVALID",
    ],
    [
      "unsafe count",
      docx({ omitted: [{ omittedKind: "image", count: 2 ** 53 }] }),
      "MANIFEST_INVALID",
    ],
    ["omitted not an array", docx({ omitted: {} }), "MANIFEST_INVALID"],
    ["blank document id", docx({ documentId: "  " }), "MANIFEST_INVALID"],
    ["unknown format", docx({ fileFormat: "rtf" }), "MANIFEST_INVALID"],
  ])("%s", (_name, value, expected) => {
    expect(code(value)).toBe(expected);
  });

  it("lists the omitted kinds in code unit order, as JCS sorts", () => {
    expect([...IMPORT_OMITTED_KINDS_V2].sort()).toEqual([...IMPORT_OMITTED_KINDS_V2]);
  });

  it("returns a frozen copy without the caller's objects", () => {
    const value = docx();
    const parsed = parseImportManifestV2(value);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(Object.isFrozen(parsed.manifest)).toBe(true);
    expect(parsed.manifest).not.toBe(value);
    expect("omitted" in parsed.manifest && Object.isFrozen(parsed.manifest.omitted[0])).toBe(true);
  });
});

describe("import manifest v2: B3", () => {
  const parsed = parseImportManifestV2(docx());
  if (!parsed.ok) throw new Error("fixture");
  const manifest = parsed.manifest;
  const same: ImportRecomputedV2 = {
    rawSha256: "1".repeat(64),
    rawByteLength: 48213,
    contentSha256: "2".repeat(64),
    traces: [{ traceKind: "comment", count: 2 }],
    omitted: [{ omittedKind: "image", count: 3 }],
  };
  const withoutOmitted: ImportRecomputedV2 = {
    rawSha256: same.rawSha256,
    rawByteLength: same.rawByteLength,
    contentSha256: same.contentSha256,
    traces: same.traces,
  };
  it.each([
    ["same", same, "ok"],
    ["raw hash", { ...same, rawSha256: "3".repeat(64) }, "RAW_SHA256_MISMATCH"],
    ["length", { ...same, rawByteLength: 1 }, "RAW_BYTE_LENGTH_MISMATCH"],
    ["content", { ...same, contentSha256: "4".repeat(64) }, "CONTENT_SHA256_MISMATCH"],
    ["traces", { ...same, traces: [] }, "TRACES_MISMATCH"],
    [
      "omitted count",
      { ...same, omitted: [{ omittedKind: "image" as const, count: 4 }] },
      "OMITTED_MISMATCH",
    ],
    ["omitted missing", withoutOmitted, "OMITTED_MISMATCH"],
  ])("%s", (_name, recomputed, expected) => {
    const result = checkImportManifestV2(manifest, recomputed);
    expect(result.ok ? "ok" : result.code).toBe(expected);
  });
});
