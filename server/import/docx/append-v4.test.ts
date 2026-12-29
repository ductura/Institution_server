import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { canonicalImportManifestV2, IMPORT_MANIFEST_SCHEMA_V2 } from "../../contracts/index.ts";
import {
  canonicalizeJcs,
  MAX_DOCUMENT_SNAPSHOT_BYTES,
  MAX_EVIDENCE_SEGMENT_BYTES,
} from "../../domain/index.ts";

import { appendDocxV4 } from "./append-v4.ts";

const documentId = "dokument-izmisljeni-uvoz";
const importId = "0b5c2a7e-3f1d-4c8e-9a6b-1d2e3f4a5b6c";
const baseParagraph = {
  type: "paragraph",
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  children: [{ type: "text", text: "Postojeći rad", marks: [] }],
};
const importedParagraph = {
  type: "paragraph",
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  children: [
    { type: "text", text: "Čaj od lišća", marks: ["imported"] },
    { type: "footnote", text: "Izmišljena bilješka" },
  ],
};
const importedTable = {
  type: "table",
  id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  header: true,
  stripes: false,
  landscape: false,
  rows: [
    ["Stavka", "Masa"],
    ["Lišće", "12 kg"],
  ],
};
const baseDocument = {
  schemaVersion: 4,
  nodes: [baseParagraph],
  sources: [
    {
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      type: "book",
      authors: [{ kind: "person", family: "Izmišljena", given: "Ana" }],
      year: 2019,
      title: "Izvor",
      place: "Zagreb",
      publisher: "Izmišljena naklada",
    },
  ],
  cover: { place: "Zagreb" },
};
const importedDocument = {
  schemaVersion: 4,
  nodes: [importedParagraph, importedTable],
  sources: [],
};
const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

function pinned(
  base: unknown = baseDocument,
  imported: unknown = importedDocument,
  contentSchemaVersion: 4 | 5 = 4,
) {
  const contentCanonical = canonicalizeJcs(imported);
  const manifestText = canonicalImportManifestV2({
    manifestSchema: IMPORT_MANIFEST_SCHEMA_V2,
    importId,
    documentId,
    importKind: "file-upload",
    fileFormat: "docx",
    contentSchemaVersion,
    rawByteLength: 1,
    rawSha256: sha256Hex("x"),
    contentSha256: sha256Hex(contentCanonical),
    traces: [],
    omitted: [],
  });
  const baseCanonical = canonicalizeJcs(base);
  return {
    documentId,
    importId,
    manifestSha256: sha256Hex(manifestText),
    base: { contentCanonical: baseCanonical, sha256: sha256Hex(baseCanonical) },
    artifact: { contentCanonical, manifestText },
  };
}

describe("appendDocxV4", () => {
  it("appends the verified V4 fragment without changing the existing document", async () => {
    const input = pinned();
    const expected = { ...baseDocument, nodes: [baseParagraph, importedParagraph, importedTable] };
    const finalDocumentCanonical = canonicalizeJcs(expected);
    const importedContentHash = sha256Hex(input.artifact.contentCanonical);
    const finalDocumentHash = sha256Hex(finalDocumentCanonical);
    expect(finalDocumentHash).not.toBe(importedContentHash);
    expect(await appendDocxV4(input)).toEqual({
      ok: true,
      document: expected,
      finalDocumentCanonical,
      initialDocumentHash: input.base.sha256,
      importedContentHash,
      finalDocumentHash,
    });
  });

  // ED-OGL-POPISI-SRV-2: a v5 work takes the v4 fragment and stays v5; a v3
  // work and a v5 fragment are refused (the import still builds v4 only).
  it("appends the V4 fragment to a v5 work, which stays v5", async () => {
    const base = {
      ...baseDocument,
      schemaVersion: 5,
      nodes: [{ ...baseParagraph, align: "center", indent: 1 }],
    };
    const result = await appendDocxV4(pinned(base));
    expect(result.ok && result.document).toEqual({
      ...base,
      nodes: [...base.nodes, importedParagraph, importedTable],
    });
    expect(result.ok && JSON.parse(result.finalDocumentCanonical).schemaVersion).toBe(5);
  });

  it("refuses a manifest that names document v5, whatever its content", async () => {
    const refused = { ok: false, reason: "invalid_artifact" };
    const v5 = { ...importedDocument, schemaVersion: 5 };
    expect(await appendDocxV4(pinned(baseDocument, importedDocument, 5))).toEqual(refused);
    expect(await appendDocxV4(pinned(baseDocument, v5, 5))).toEqual(refused);
  });

  it("refuses a v3 base and a v5 fragment", async () => {
    const v3 = { schemaVersion: 3, nodes: [baseParagraph], sources: [] };
    expect(await appendDocxV4(pinned(v3))).toEqual({ ok: false, reason: "invalid_base" });
    const v5Base = { ...baseDocument, schemaVersion: 5 };
    const v5Fragment = { ...importedDocument, schemaVersion: 5 };
    expect(await appendDocxV4(pinned(v5Base, v5Fragment))).toEqual({
      ok: false,
      reason: "invalid_artifact",
    });
  });

  it.each([4, 5])(
    "does not append the same fragment twice to a v%i work",
    async (schemaVersion) => {
      const input = pinned({ ...baseDocument, schemaVersion });
      const first = await appendDocxV4(input);
      if (!first.ok) throw new Error(first.reason);
      expect(first.document.nodes).toEqual([baseParagraph, importedParagraph, importedTable]);
      expect(first.document.schemaVersion).toBe(schemaVersion);

      // A retry against the saved result still carries the reviewed base hash.
      // Even replacing it with the current hash must not duplicate the imported nodes.
      const retry = (sha256: string) =>
        appendDocxV4({
          ...input,
          base: { contentCanonical: first.finalDocumentCanonical, sha256 },
        });
      expect(await retry(input.base.sha256)).toEqual({ ok: false, reason: "base_mismatch" });
      expect(await retry(first.finalDocumentHash)).toEqual({
        ok: false,
        reason: "node_id_collision",
      });
    },
  );

  it("rejects a stale base hash and refuses a noncanonical base with a matching hash", async () => {
    const input = pinned();
    expect(
      await appendDocxV4({ ...input, base: { ...input.base, sha256: sha256Hex("old") } }),
    ).toEqual({ ok: false, reason: "base_mismatch" });
    const contentCanonical = ` ${input.base.contentCanonical}`;
    expect(
      await appendDocxV4({
        ...input,
        base: { contentCanonical, sha256: sha256Hex(contentCanonical) },
      }),
    ).toEqual({ ok: false, reason: "invalid_base" });
  });

  it("rejects another work, import, manifest pin or modified fragment", async () => {
    const input = pinned();
    for (const changed of [
      { ...input, documentId: "drugi-dokument" },
      { ...input, importId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" },
      { ...input, manifestSha256: sha256Hex("other") },
      {
        ...input,
        artifact: {
          ...input.artifact,
          contentCanonical: input.artifact.contentCanonical.replace("Čaj", "Sok"),
        },
      },
    ]) {
      expect(await appendDocxV4(changed)).toEqual({ ok: false, reason: "invalid_artifact" });
    }
  });

  it("rejects an ID already present in the work even in a different case", async () => {
    const input = pinned(baseDocument, {
      ...importedDocument,
      nodes: [{ ...importedParagraph, id: baseParagraph.id.toUpperCase() }, importedTable],
    });
    expect(await appendDocxV4(input)).toEqual({ ok: false, reason: "node_id_collision" });
  });

  it("applies the evidence byte caps to each input and the complete snapshot", async () => {
    const input = pinned();
    expect(
      await appendDocxV4({
        ...input,
        artifact: {
          ...input.artifact,
          contentCanonical: "x".repeat(MAX_EVIDENCE_SEGMENT_BYTES + 1),
        },
      }),
    ).toEqual({ ok: false, reason: "too_large" });

    // Both halves fit independently. Their UTF-8 bytes plus the document
    // structure put the combined snapshot past the existing evidence cap.
    const text = "ž".repeat(Math.ceil(MAX_DOCUMENT_SNAPSHOT_BYTES / 4));
    const large = pinned(
      {
        ...baseDocument,
        nodes: [{ ...baseParagraph, children: [{ type: "text", text, marks: [] }] }],
      },
      {
        ...importedDocument,
        nodes: [{ ...importedParagraph, children: [{ type: "text", text, marks: ["imported"] }] }],
      },
    );
    expect(Buffer.byteLength(large.base.contentCanonical, "utf8")).toBeLessThan(
      MAX_DOCUMENT_SNAPSHOT_BYTES,
    );
    expect(Buffer.byteLength(large.artifact.contentCanonical, "utf8")).toBeLessThan(
      MAX_EVIDENCE_SEGMENT_BYTES,
    );
    expect(await appendDocxV4(large)).toEqual({ ok: false, reason: "too_large" });
  });
});
