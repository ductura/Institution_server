// NF-S-IZVOZ-SVE-SRV: the package of all own works of one student. Same
// contents give the same bytes; the portable record inside is the same bytes
// student.portable-record.get gives and its signature verifies with the key in
// the package; a missing converter, a failing converter or a pending receipt
// is a named gap, not a failure; nothing states who wrote the text and no
// time per change is written. Every value is invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import {
  LABELS,
  ORIGIN,
  PAYLOAD,
  RECEIPT_KEY,
  sourceOf,
  SUBMISSION_ID,
  unzipStored,
} from "../../../test-support/portable-record/index.ts";
import {
  digestSubmissionReceiptPayloadV2,
  isSignedSubmissionReceiptV2,
  REVISION_ZERO_V4_JCS,
  verifySignedSubmissionReceiptV2,
} from "../../domain/index.ts";
import {
  buildPortableRecord,
  PENDING_DAILY_ROOT,
  PORTABLE_RECORD_FILES,
} from "../portable-record/index.ts";

import {
  buildOwnWorksPackage,
  OWN_WORKS_EXPORT_FORMAT,
  type OwnWorksPackageContents,
  type OwnWorksPackageOptions,
} from "./index.ts";

const decoder = new TextDecoder();
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const WORK_A = "demo-rad-predani";
const WORK_B = "demo-rad-nepredani";
const BODY = REVISION_ZERO_V4_JCS;
const CODE = "DK7M-4Q9P-X2HT-R8VN";
const REQUESTED_AT = "2026-11-20T10:58:00.123Z";
const SAVED_AT = "2026-11-18T08:00:00.000Z";

const options: OwnWorksPackageOptions = {
  origin: ORIGIN,
  receiptLabels: LABELS,
  docxLabels: merlinHr.exportLabels,
  convertPdf: null,
  readme: "Izmisljeni opis paketa.",
  citationsNotPrinted: "Izmisljena oznaka o navodima.",
};
const fakePdf = async () => Buffer.from("%PDF-izmisljeni");

async function contents(): Promise<OwnWorksPackageContents> {
  const digest = await digestSubmissionReceiptPayloadV2({
    ...PAYLOAD,
    documentId: WORK_A,
    artifactSha256: sha(new TextEncoder().encode(BODY)),
  });
  const source = await sourceOf(
    { ...PAYLOAD, documentId: WORK_A, artifactSha256: sha(new TextEncoder().encode(BODY)) },
    BODY,
  );
  expect(source.payloadDigestSha256).toBe(digest.sha256);
  return {
    works: [
      {
        workId: WORK_B,
        workKind: "essay",
        assignmentId: "demo-zadatak-2",
        assignmentTitle: "Izmisljeni zadatak B",
        courseName: "Izmisljeni kolegij",
        academicYear: "2026/2027",
        latest: { revision: 2, body: BODY, savedAt: SAVED_AT },
        evidence: {
          evidencePackageId: "demo-paket-b",
          evidenceDomainId: PAYLOAD.evidenceDomainId,
          segments: [
            {
              segmentHash: "b".repeat(64),
              receipt: {
                payload: JSON.stringify({ demo: "potvrda-segmenta" }),
                signature: { demo: 1 },
              },
            },
            { segmentHash: "c".repeat(64), receipt: null },
          ],
        },
      },
      {
        workId: WORK_A,
        workKind: "essay",
        assignmentId: PAYLOAD.assignmentId,
        assignmentTitle: "Izmisljeni zadatak A",
        courseName: "Izmisljeni kolegij",
        academicYear: "2026/2027",
        latest: { revision: 7, body: BODY, savedAt: SAVED_AT },
        evidence: null,
      },
    ],
    submissions: [
      {
        submissionId: SUBMISSION_ID,
        documentId: WORK_A,
        assignmentId: PAYLOAD.assignmentId,
        revision: PAYLOAD.revision,
        requestedAt: REQUESTED_AT,
        artifactSha256: sha(new TextEncoder().encode(BODY)),
        body: BODY,
        receipt: {
          payload: source.receiptPayload,
          payloadDigestSha256: source.payloadDigestSha256,
          signature: source.signature,
        },
        confirmationCode: CODE,
      },
    ],
    declarations: [
      {
        documentId: WORK_A,
        revision: PAYLOAD.revision,
        payload: JSON.stringify({ demo: "izjava" }),
        contentSha256: "d".repeat(64),
      },
    ],
    notes: [
      {
        noteId: "demo-biljeska-1",
        assignmentId: PAYLOAD.assignmentId,
        createdAt: "2026-11-19T10:00:00.000Z",
        text: "Izmisljena biljeska.",
      },
    ],
    keys: [{ ...RECEIPT_KEY }],
  };
}

async function built(c: OwnWorksPackageContents, o: OwnWorksPackageOptions = options) {
  const result = await buildOwnWorksPackage(c, o);
  if (result.status !== "built") throw new Error(`refused: ${result.reason}`);
  return result;
}

const manifestOf = (files: Map<string, Uint8Array>) =>
  JSON.parse(decoder.decode(files.get("manifest.json")!)) as {
    format: string;
    works: {
      folder: string;
      workId: string;
      submissions: { folder: string; files: string[]; gaps: string[] }[];
      latestVersion: { revision: number; files: string[] } | null;
      gaps: string[];
    }[];
    files: { name: string; bytes: number; sha256: string }[];
  };

/** One of the shared examples (DAN-1678): a v4 work that cites. */
const CITING = JSON.stringify(
  (
    JSON.parse(
      readFileSync(new URL("../../domain/citation/examples.json", import.meta.url), "utf8"),
    ) as { cases: { document: unknown }[] }
  ).cases[0]!.document,
);

describe("buildOwnWorksPackage", () => {
  it("says which work has files without its citations, and nothing for the others", async () => {
    const c = await contents();
    const [first, second] = c.works;
    const citing = { ...first!, latest: { ...first!.latest!, body: CITING } };
    const files = unzipStored((await built({ ...c, works: [citing, second!] })).bytes);
    const manifest = manifestOf(files);
    const marked = manifest.works.filter((work) => work.gaps.includes("citations_not_printed"));
    expect(marked.map((work) => work.workId)).toEqual([WORK_B]);
    expect(manifest.works.flatMap((work) => work.submissions.flatMap((s) => s.gaps))).not.toContain(
      "citations_not_printed",
    );
    expect(decoder.decode(files.get("procitaj-me.txt")!)).toBe(
      `${options.readme}\n\n${marked[0]!.folder}: ${options.citationsNotPrinted}\n`,
    );
    // The stored text still holds every citation.
    expect(decoder.decode(files.get(`${marked[0]!.folder}/zadnja-verzija.json`)!)).toBe(CITING);
  });

  it("holds the expected names, the same portable record bytes and a verifying signature", async () => {
    const c = await contents();
    const result = await built(c, { ...options, convertPdf: fakePdf });
    expect(result.names).toEqual([
      "manifest.json",
      "biljeske.json",
      "kljucevi-potvrda.json",
      "procitaj-me.txt",
      "radovi/001/predaja-01/izjava.json",
      "radovi/001/predaja-01/predani-tekst.json",
      "radovi/001/predaja-01/prenosivi-zapis.zip",
      "radovi/001/predaja-01/rad.docx",
      "radovi/001/predaja-01/rad.pdf",
      "radovi/001/rad.json",
      "radovi/002/evidencija.json",
      "radovi/002/rad.json",
      "radovi/002/zadnja-verzija.docx",
      "radovi/002/zadnja-verzija.json",
    ]);
    const files = unzipStored(result.bytes);
    expect(decoder.decode(files.get("procitaj-me.txt")!)).toBe(`${options.readme}\n`);
    expect(files.get("radovi/001/predaja-01/predani-tekst.json")).toEqual(
      new TextEncoder().encode(BODY),
    );

    const source = await sourceOf(
      { ...PAYLOAD, documentId: WORK_A, artifactSha256: sha(new TextEncoder().encode(BODY)) },
      BODY,
    );
    const direct = await buildPortableRecord({
      submissionId: SUBMISSION_ID,
      source,
      dailyRoot: PENDING_DAILY_ROOT,
      origin: ORIGIN,
      labels: LABELS,
      confirmationCode: CODE,
    });
    if (direct.status !== "built") throw new Error("direct build refused");
    const record = files.get("radovi/001/predaja-01/prenosivi-zapis.zip")!;
    expect(Buffer.from(record)).toEqual(Buffer.from(direct.bytes));

    // The signature of the record in the package verifies with the key of the package.
    const inner = unzipStored(record);
    const receipt: unknown = JSON.parse(decoder.decode(inner.get(PORTABLE_RECORD_FILES.receipt)!));
    expect(isSignedSubmissionReceiptV2(receipt)).toBe(true);
    if (!isSignedSubmissionReceiptV2(receipt)) return;
    const { receiptSchema: unusedSchema, signedAt: unusedSignedAt, ...expected } = receipt.payload;
    void unusedSchema;
    void unusedSignedAt;
    const keyFile = JSON.parse(decoder.decode(files.get("kljucevi-potvrda.json")!)) as {
      keys: Record<string, unknown>[];
    };
    const verdict = await verifySignedSubmissionReceiptV2(receipt, expected, [
      { ...keyFile.keys[0]!, algorithm: "Ed25519", encoding: "spki-der", purpose: "receipt" },
    ]);
    expect(verdict.ok).toBe(true);

    const manifest = manifestOf(files);
    expect(manifest.format).toBe(OWN_WORKS_EXPORT_FORMAT);
    expect(manifest.works.map((w) => [w.folder, w.workId])).toEqual([
      ["radovi/001", WORK_A],
      ["radovi/002", WORK_B],
    ]);
    expect(manifest.works[1]!.latestVersion).toEqual({
      revision: 2,
      files: ["evidencija.json", "zadnja-verzija.docx", "zadnja-verzija.json"],
    });
    expect(manifest.files.map((f) => f.name)).toEqual(result.names.slice(1));
    for (const entry of manifest.files) {
      const bytes = files.get(entry.name)!;
      expect(entry.sha256).toBe(sha(bytes));
      expect(entry.bytes).toBe(bytes.byteLength);
    }
    const evidence = JSON.parse(decoder.decode(files.get("radovi/002/evidencija.json")!)) as {
      segments: { segmentHash: string; receipt: unknown }[];
    };
    expect(evidence.segments.map((s) => s.segmentHash)).toEqual(["b".repeat(64), "c".repeat(64)]);
    expect(evidence.segments[1]!.receipt).toBeNull();
  });

  it("is deterministic", async () => {
    const o = { ...options, convertPdf: fakePdf };
    const a = await built(await contents(), o);
    const b = await built(await contents(), o);
    expect(Buffer.from(a.bytes)).toEqual(Buffer.from(b.bytes));
    expect(a.sha256).toBe(b.sha256);
  });

  it("names a missing or failing converter as a gap and still builds", async () => {
    const none = manifestOf(unzipStored((await built(await contents())).bytes));
    expect(none.works[0]!.submissions[0]!.gaps).toEqual(["pdf_converter_missing"]);
    const failing = await built(await contents(), {
      ...options,
      convertPdf: async () => {
        throw new Error("demo");
      },
    });
    const manifest = manifestOf(unzipStored(failing.bytes));
    expect(manifest.works[0]!.submissions[0]!.gaps).toEqual(["pdf_failed"]);
    expect(failing.names).not.toContain("radovi/001/predaja-01/rad.pdf");
  });

  it("names an unreadable text as a gap", async () => {
    const c = await contents();
    const work = c.works[0]!;
    const result = await built({
      ...c,
      works: [
        { ...work, latest: { revision: 1, body: "obican tekst", savedAt: SAVED_AT } },
        c.works[1]!,
      ],
    });
    const manifest = manifestOf(unzipStored(result.bytes));
    expect(manifest.works[1]!.gaps).toEqual(["docx_unreadable"]);
    expect(result.names).toContain("radovi/002/zadnja-verzija.txt");
  });

  it("refuses a submission without a work", async () => {
    const c = await contents();
    const result = await buildOwnWorksPackage({ ...c, works: [c.works[0]!] }, options);
    expect(result).toEqual({ status: "refused", reason: "submission_without_work" });
  });

  it("writes no portable record while the receipt waits", async () => {
    const c = await contents();
    const result = await built({
      ...c,
      submissions: [{ ...c.submissions[0]!, receipt: null, confirmationCode: null }],
    });
    expect(result.names.some((n) => n.endsWith("prenosivi-zapis.zip"))).toBe(false);
    const manifest = manifestOf(unzipStored(result.bytes));
    expect(manifest.works[0]!.submissions[0]!.gaps).toContain("receipt_pending");
  });

  it("names a missing key as a gap", async () => {
    const result = await built({ ...(await contents()), keys: [] });
    const manifest = manifestOf(unzipStored(result.bytes));
    expect(manifest.works[0]!.submissions[0]!.gaps).toContain(
      "portable_record_unavailable:key_missing",
    );
  });

  it("states no authorship and no time per change", async () => {
    const result = await built(await contents(), { ...options, convertPdf: fakePdf });
    const files = unzipStored(result.bytes);
    for (const [name, bytes] of files) {
      if (!/\.(json|txt)$/.test(name)) continue;
      const text = decoder.decode(bytes);
      expect(text.toLowerCase()).not.toContain("autorstv");
      expect(text).not.toContain("savedAt");
      expect(text).not.toContain(SAVED_AT);
    }
  });
});
