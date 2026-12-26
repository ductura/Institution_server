// NF-S-IZVOZ-SVE-SRV: the package of all own works of one student. Same
// contents give the same bytes; the portable record inside is the same bytes
// student.portable-record.get gives and its signature verifies with the key in
// the package; a missing converter, a failing converter or a pending receipt
// is a named gap, not a failure; nothing states who wrote the text and no
// time per change is written. Every value is invented.
import { V5_RELEASE_BODY, V5_RELEASE_TOKENS } from "../../../test-support/v5-release/index.ts";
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

/** `submitted` is the text of the one submission, of WORK_A. */
async function contents(submitted = BODY): Promise<OwnWorksPackageContents> {
  const digest = await digestSubmissionReceiptPayloadV2({
    ...PAYLOAD,
    documentId: WORK_A,
    artifactSha256: sha(new TextEncoder().encode(submitted)),
  });
  const source = await sourceOf(
    { ...PAYLOAD, documentId: WORK_A, artifactSha256: sha(new TextEncoder().encode(submitted)) },
    submitted,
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
              own: true,
              receipt: {
                payload: JSON.stringify({ demo: "potvrda-segmenta" }),
                signature: { demo: 1 },
              },
            },
            { segmentHash: "c".repeat(64), own: true, receipt: null },
          ],
        },
        team: null,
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
        team: null,
      },
    ],
    submissions: [
      {
        submissionId: SUBMISSION_ID,
        documentId: WORK_A,
        assignmentId: PAYLOAD.assignmentId,
        revision: PAYLOAD.revision,
        requestedAt: REQUESTED_AT,
        artifactSha256: sha(new TextEncoder().encode(submitted)),
        body: submitted,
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
      sharedWork: boolean;
      latestVersion: { revision: number; files: string[] } | null;
      evidenceFile: string | null;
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

  it("says it for a submission too, on that submission and once in the notice", async () => {
    const files = unzipStored((await built(await contents(CITING))).bytes);
    const manifest = manifestOf(files);
    const [submitted, other] = [WORK_A, WORK_B].map((id) =>
      manifest.works.find((work) => work.workId === id)!,
    );
    expect(submitted!.submissions.map((s) => s.gaps.includes("citations_not_printed"))).toEqual([
      true,
    ]);
    expect(other!.gaps).not.toContain("citations_not_printed");
    expect(decoder.decode(files.get("procitaj-me.txt")!)).toBe(
      `${options.readme}\n\n${submitted!.folder}: ${options.citationsNotPrinted}\n`,
    );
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
      files: ["zadnja-verzija.docx", "zadnja-verzija.json"],
    });
    expect(manifest.works.map((w) => [w.sharedWork, w.evidenceFile, w.gaps])).toEqual([
      [false, null, []],
      [false, "evidencija.json", []],
    ]);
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

  it("carries another member's segment as its hash alone and says so", async () => {
    const c = await contents();
    const [workB, workA] = c.works;
    const evidence = workB!.evidence!;
    const [mine] = evidence.segments;
    const result = await built({
      ...c,
      works: [
        workB!,
        {
          ...workA!,
          latest: null,
          evidence: {
            ...evidence,
            segments: [{ segmentHash: "e".repeat(64), own: false, receipt: null }, mine!],
          },
          team: { holder: false, submissionLeftOut: false },
        },
      ],
      declarations: [],
    });
    const files = unzipStored(result.bytes);
    // The submitted text of the team is there, also for a member who is not the holder.
    expect(result.names).toContain("radovi/001/predaja-01/predani-tekst.json");
    expect(result.names).toContain("radovi/001/predaja-01/prenosivi-zapis.zip");
    expect(JSON.parse(decoder.decode(files.get("radovi/001/evidencija.json")!))).toEqual({
      documentId: WORK_A,
      evidencePackageId: "demo-paket-b",
      evidenceDomainId: PAYLOAD.evidenceDomainId,
      segments: [
        { segmentHash: "e".repeat(64), otherMember: true },
        {
          segmentHash: "b".repeat(64),
          receipt: { payload: { demo: "potvrda-segmenta" }, signature: { demo: 1 } },
        },
      ],
    });
    const [shared] = manifestOf(files).works;
    expect(shared).toMatchObject({
      sharedWork: true,
      evidenceFile: "evidencija.json",
      gaps: ["segments_of_other_members"],
    });
    expect(shared!.submissions[0]!.gaps).toContain("declaration_of_other_member");
  });

  it("keeps the evidence of shared work without a submission and names the text it leaves out", async () => {
    const c = await contents();
    const [workB, workA] = c.works;
    const team = { holder: false, submissionLeftOut: false };
    const result = await built({ ...c, works: [{ ...workB!, latest: null, team }, workA!] });
    const work = manifestOf(unzipStored(result.bytes)).works[1]!;
    expect(work).toMatchObject({
      workId: WORK_B,
      sharedWork: true,
      submissions: [],
      latestVersion: null,
      evidenceFile: "evidencija.json",
      gaps: ["shared_text_not_included"],
    });
    expect(result.names.filter((name) => name.startsWith("radovi/002/"))).toEqual([
      "radovi/002/evidencija.json",
      "radovi/002/rad.json",
    ]);
  });

  it("says that shared work has a submission made without this person", async () => {
    const c = await contents();
    const [workB, workA] = c.works;
    const team = { holder: true, submissionLeftOut: true };
    const result = await built({ ...c, works: [{ ...workB!, team }, workA!] });
    const work = manifestOf(unzipStored(result.bytes)).works[1]!;
    expect(work.workId).toBe(WORK_B);
    expect(work.sharedWork).toBe(true);
    expect(work.latestVersion?.revision).toBe(2);
    expect(work.gaps).toEqual(["submission_without_this_person"]);
  });

  it("writes the evidence of individual work only while it is not submitted", async () => {
    const c = await contents();
    const [workB, workA] = c.works;
    const result = await built({ ...c, works: [workB!, { ...workA!, evidence: workB!.evidence }] });
    expect(result.names).not.toContain("radovi/001/evidencija.json");
    expect(manifestOf(unzipStored(result.bytes)).works[0]!.evidenceFile).toBeNull();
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

it("preserves a v5 submission in the own-works export, with its exact portable bytes and manifest hashes", async () => {
  const files = unzipStored((await built(await contents(V5_RELEASE_BODY))).bytes);
  const folder = "radovi/001/predaja-01";
  expect(decoder.decode(files.get(`${folder}/predani-tekst.json`)!)).toBe(V5_RELEASE_BODY);
  const docx = files.get(`${folder}/rad.docx`)!;
  for (const token of V5_RELEASE_TOKENS) expect(decoder.decode(docx)).toContain(token);
  const portable = unzipStored(files.get(`${folder}/prenosivi-zapis.zip`)!);
  expect(decoder.decode(portable.get(PORTABLE_RECORD_FILES.text)!)).toBe(V5_RELEASE_BODY);
  for (const entry of manifestOf(files).files)
    expect(sha(files.get(entry.name)!)).toBe(entry.sha256);
});
