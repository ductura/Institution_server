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
  ELEMENTS,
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
  KNOWN_PRINT_VERSIONS,
  REVISION_ZERO_V4_JCS,
  type PrintedStyleId,
  verifySignedSubmissionReceiptV2,
} from "../../domain/index.ts";
import { renderWorkDocx } from "../export/index.ts";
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
import { OWN_WORKS_FILE_OVERHEAD } from "./own-contents.ts";
import type { OwnWorksPrint } from "./own-package.ts";

const decoder = new TextDecoder();
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const WORK_A = "demo-rad-predani";
const WORK_B = "demo-rad-nepredani";
const BODY = REVISION_ZERO_V4_JCS;
const CODE = "DK7M-4Q9P-X2HT-R8VN";
const REQUESTED_AT = "2026-11-20T10:58:00.123Z";
const SAVED_AT = "2026-11-18T08:00:00.000Z";
const PRINT: OwnWorksPrint = {
  citationStyle: "fpzg",
  printVersion: 1,
  fields: { title: "Demo", mentor: null },
};

const options: OwnWorksPackageOptions = {
  origin: ORIGIN,
  receiptLabels: LABELS,
  docxLabels: merlinHr.exportLabels,
  convertPdf: null,
  readme: "Izmisljeni opis paketa.",
  notPrinted: "Izmisljena oznaka o ispisu.",
  files: null,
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
        print: PRINT,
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
        print: PRINT,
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
        print: PRINT,
        receipt: {
          payload: source.receiptPayload,
          payloadDigestSha256: source.payloadDigestSha256,
          signature: source.signature,
        },
        confirmationCode: CODE,
        elements: ELEMENTS,
        titles: null,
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
    pictures: [],
    drawings: [],
    researchAttachments: [],
    versions: [],
  };
}

async function built(c: OwnWorksPackageContents, o: OwnWorksPackageOptions = options) {
  const result = await buildOwnWorksPackage(c, o);
  if (result.status !== "built") throw new Error(`refused: ${result.reason}`);
  return result;
}

type ManifestFile = { file: string | null; gap: string | null };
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
      pictures: ManifestFile[];
      drawings: { title: string; versions: (ManifestFile & { preview: ManifestFile | null })[] }[];
      researchAttachments: (ManifestFile & { descriptions: { version: number }[] })[];
      history: { file: string; versions: number; texts: number } | null;
    }[];
    filesWithoutWork: { folder: string; assignmentId: string; pictures: ManifestFile[] }[];
    files: { name: string; bytes: number; sha256: string }[];
  };

/** The shared examples (DAN-1678): v4 works that cite, with what each style prints. */
const { cases } = JSON.parse(
  readFileSync(new URL("../../domain/citation/examples.json", import.meta.url), "utf8"),
) as { cases: { document: { schemaVersion: number } }[] };
const CITING = JSON.stringify(cases[0]!.document);
/** The work's own export of the same text, the one the package has to match. */
const ownExport = (body: string, revision: number, savedAt: string, style: PrintedStyleId) => {
  const docx = renderWorkDocx({
    body,
    revision,
    savedAt,
    labels: options.docxLabels,
    citations: { kind: "styled", style },
    // As the work's own export, which reads the title for a cover without a level 1 heading.
    fields: { title: "Demo", mentor: null },
  });
  if (docx.status !== "rendered") throw new Error(docx.reason);
  return sha(docx.bytes);
};

describe("buildOwnWorksPackage", () => {
  it.each([4, 5])("prints a v%i work as its own export, in the style of each text", async (v) => {
    const body = JSON.stringify({ ...cases[0]!.document, schemaVersion: v });
    const c = await contents(body);
    const [last, submitted] = c.works;
    const files = unzipStored(
      (
        await built({
          ...c,
          works: [
            {
              ...last!,
              latest: { ...last!.latest!, body },
              print: {
                citationStyle: "ieee",
                printVersion: 1,
                fields: { title: "Demo", mentor: null },
              },
            },
            // The style of now does not reach the submission.
            {
              ...submitted!,
              print: {
                citationStyle: "ieee",
                printVersion: 1,
                fields: { title: "Demo", mentor: null },
              },
            },
          ],
          submissions: [
            {
              ...c.submissions[0]!,
              print: {
                citationStyle: "apa",
                printVersion: 1,
                fields: { title: "Demo", mentor: null },
              },
            },
          ],
        })
      ).bytes,
    );
    const { works } = manifestOf(files);
    const folder = (id: string) => works.find((work) => work.workId === id)!.folder;
    const ofLast = sha(files.get(`${folder(WORK_B)}/zadnja-verzija.docx`)!);
    const ofSubmission = sha(files.get(`${folder(WORK_A)}/predaja-01/rad.docx`)!);
    expect(ofLast).toBe(ownExport(body, 2, SAVED_AT, "ieee"));
    expect(ofLast).not.toBe(ownExport(body, 2, SAVED_AT, "apa"));
    expect(ofSubmission).toBe(ownExport(body, PAYLOAD.revision, REQUESTED_AT, "apa"));
    expect(ofSubmission).not.toBe(ownExport(body, PAYLOAD.revision, REQUESTED_AT, "ieee"));
    expect(decoder.decode(files.get("procitaj-me.txt")!)).toBe(`${options.readme}\n`);
  });

  it.each([[null], [KNOWN_PRINT_VERSIONS.at(-1)! + 1]])(
    "under the print version %s gives the exact text only, and says so on that work",
    async (printVersion) => {
      const c = await contents(CITING);
      const files = unzipStored(
        (
          await built(
            {
              ...c,
              submissions: [
                {
                  ...c.submissions[0]!,
                  print: {
                    citationStyle: "apa",
                    printVersion,
                    fields: { title: "Demo", mentor: null },
                  },
                },
              ],
            },
            { ...options, convertPdf: fakePdf },
          )
        ).bytes,
      );
      const { works } = manifestOf(files);
      const [submitted, other] = [WORK_A, WORK_B].map((id) => works.find((w) => w.workId === id)!);
      const [submission] = submitted!.submissions;
      expect(submission!.gaps).toEqual(["print_version_unknown"]);
      expect(submission!.files).toEqual([
        "izjava.json",
        "predani-tekst.json",
        "prenosivi-zapis.zip",
      ]);
      expect(decoder.decode(files.get(`${submission!.folder}/predani-tekst.json`)!)).toBe(CITING);
      expect(other!.gaps).toEqual([]);
      expect(other!.latestVersion!.files).toContain("zadnja-verzija.docx");
      expect(decoder.decode(files.get("procitaj-me.txt")!)).toBe(
        `${options.readme}\n\n${submitted!.folder}: ${options.notPrinted}\n`,
      );
    },
  );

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
      elements: ELEMENTS,
      titles: null,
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
      gaps: ["segments_of_other_members", "history_of_shared_work"],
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
      gaps: ["shared_text_not_included", "history_of_shared_work"],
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
    expect(work.gaps).toEqual(["history_of_shared_work", "submission_without_this_person"]);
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

// TEH-140: the pictures, drawings, research attachments and saved versions.
describe("buildOwnWorksPackage with the files and the history", () => {
  const MINUTE = "2026-11-17T08:05:00.000Z";
  const HERE = "demo-zadatak-2";
  const fileOf = (data: string, mediaType: string) => ({
    mediaType,
    byteSize: Buffer.byteLength(data),
    sha256: sha(Buffer.from(data)),
    storageRef: data,
  });
  const picture = (id: string, assignmentId = HERE) => ({
    ...fileOf(`slika-${id}`, "image/png"),
    assignmentId,
    attachmentId: id,
    pixelWidth: 3,
    pixelHeight: 2,
  });
  const drawing = (version: number, over: object = {}) => ({
    ...fileOf(`crtez-${version}`, "image/png"),
    assignmentId: HERE,
    drawingId: "crtez",
    title: "Izmisljeni presjek",
    version,
    summary: version === 1 ? null : "Izmisljena dopuna",
    savedAt: MINUTE,
    fileName: "Presjek (konacni).PNG",
    preview: null,
    ...over,
  });
  const dataset = (version: number) => ({
    ...fileOf("izmisljeni-skup", "text/csv"),
    assignmentId: HERE,
    attachmentId: "skup",
    kind: "dataset",
    fileName: "../mjerenja.csv",
    version,
    title: "Izmisljena mjerenja",
    authors: ["Izmisljena Osoba"],
    year: 2026,
    versionLabel: null,
    description: null,
    license: null,
    included: true,
    savedAt: MINUTE,
  });
  const version = (revision: number, over: object = {}) => ({
    documentId: WORK_B,
    revision,
    savedAt: MINUTE,
    contentSha256: sha(Buffer.from(BODY)),
    name: null,
    restoredFromRevision: null,
    submitted: false,
    body: BODY as string | null,
    ...over,
  });
  /** The bytes of an invented file are its storage reference. */
  const storage = { read: async (ref: string) => Buffer.from(ref) };
  const withFiles: OwnWorksPackageOptions = { ...options, files: storage };
  const full = async (): Promise<OwnWorksPackageContents> => ({
    ...(await contents()),
    pictures: [picture("b"), picture("a")],
    drawings: [
      drawing(1),
      drawing(2, {
        ...fileOf("crtez-dwg", "image/vnd.dwg"),
        fileName: "presjek.dwg",
        preview: fileOf("prikaz", "application/pdf"),
      }),
    ],
    researchAttachments: [dataset(2), dataset(1)],
    versions: [
      version(2, { restoredFromRevision: 1 }),
      version(1, { name: "Izmisljena tocka" }),
      version(3, { body: null }),
    ],
  });
  const workOf = (files: Map<string, Uint8Array>, id = WORK_B) =>
    manifestOf(files).works.find((work) => work.workId === id)!;

  it("writes every file under a name of its own, with its hash in the manifest", async () => {
    const result = await built(await full(), withFiles);
    const files = unzipStored(result.bytes);
    const text = (name: string) => decoder.decode(files.get(`radovi/002/${name}`)!);
    expect(
      result.names.filter((n) => /^radovi\/002\/(slike|crtezi|prilozi|povijest)/.test(n)),
    ).toEqual([
      "radovi/002/crtezi/001-v001.png",
      "radovi/002/crtezi/001-v002-prikaz.pdf",
      "radovi/002/crtezi/001-v002.dwg",
      "radovi/002/povijest/000001.json",
      "radovi/002/povijest/000002.json",
      "radovi/002/povijest/popis.json",
      "radovi/002/prilozi/001.csv",
      "radovi/002/slike/001.png",
      "radovi/002/slike/002.png",
    ]);
    expect(text("slike/001.png")).toBe("slika-a");
    expect(text("crtezi/001-v002.dwg")).toBe("crtez-dwg");
    expect(text("crtezi/001-v002-prikaz.pdf")).toBe("prikaz");
    expect(text("prilozi/001.csv")).toBe("izmisljeni-skup");
    expect(text("povijest/000001.json")).toBe(BODY);
    const work = workOf(files);
    expect(work.drawings[0]!.versions).toMatchObject([
      { version: 1, fileName: "Presjek (konacni).PNG", gap: null, preview: null },
      { version: 2, gap: null, preview: { gap: null, sha256: sha(Buffer.from("prikaz")) } },
    ]);
    expect(work.researchAttachments).toMatchObject([
      { fileName: "../mjerenja.csv", descriptions: [{ version: 1 }, { version: 2 }] },
    ]);
    for (const entry of manifestOf(files).files)
      expect(sha(files.get(entry.name)!)).toBe(entry.sha256);
  });

  it("lists every saved version to the minute, also one without its text", async () => {
    const files = unzipStored((await built(await full(), withFiles)).bytes);
    expect(workOf(files).history).toEqual({ file: "povijest/popis.json", versions: 3, texts: 2 });
    const listed = decoder.decode(files.get("radovi/002/povijest/popis.json")!);
    const one = { savedAt: MINUTE, sha256: sha(Buffer.from(BODY)), submitted: false };
    // Exactly these fields: nothing on how much a version changed.
    expect(JSON.parse(listed)).toEqual({
      versions: [
        {
          ...{ ...one, revision: 1, name: "Izmisljena tocka", restoredFromRevision: null },
          ...{ file: "000001.json", gap: null },
        },
        {
          ...{ ...one, revision: 2, name: null, restoredFromRevision: 1 },
          ...{ file: "000002.json", gap: null },
        },
        {
          ...{ ...one, revision: 3, name: null, restoredFromRevision: null },
          ...{ file: null, gap: "over_limit" },
        },
      ],
    });
    expect(workOf(files, WORK_A).history).toBeNull();
  });

  it.each([
    ["no storage", null, "missing"],
    [
      "a storage that fails",
      {
        read: async () => {
          throw new Error("demo");
        },
      },
      "missing",
    ],
    ["other bytes of the same length", { read: async () => Buffer.from("SLIKA-a") }, "changed"],
    ["a shorter file", { read: async () => Buffer.from("s") }, "changed"],
  ])("names a file it cannot write as a gap: %s", async (_what, files, gap) => {
    const c = { ...(await contents()), pictures: [picture("a")] };
    const result = await built(c, { ...options, files });
    expect(result.names.some((name) => name.includes("/slike/"))).toBe(false);
    expect(workOf(unzipStored(result.bytes)).pictures).toMatchObject([
      { attachmentId: "a", file: null, gap },
    ]);
  });

  it("leaves out the older version of a drawing first when the limit is reached", async () => {
    const c = { ...(await contents()), drawings: [drawing(1), drawing(2)] };
    const maxFileBytes = OWN_WORKS_FILE_OVERHEAD + 10;
    const result = await built(c, { ...withFiles, maxFileBytes });
    expect(workOf(unzipStored(result.bytes)).drawings[0]!.versions).toMatchObject([
      { version: 1, file: null, gap: "over_limit" },
      { version: 2, gap: null },
    ]);
  });

  it("gives the files of an assignment to its first work, and keeps those of no work", async () => {
    const c = await contents();
    const [workB, workA] = c.works;
    const result = await built(
      {
        ...c,
        works: [workB!, { ...workA!, assignmentId: HERE }],
        submissions: [{ ...c.submissions[0]!, assignmentId: HERE }],
        pictures: [picture("a"), picture("c", "demo-zadatak-9")],
      },
      withFiles,
    );
    const files = unzipStored(result.bytes);
    expect(workOf(files, WORK_A).pictures).toHaveLength(1);
    expect(workOf(files, WORK_B).pictures).toEqual([]);
    expect(manifestOf(files).filesWithoutWork).toMatchObject([
      { folder: "ostali-prilozi/001", assignmentId: "demo-zadatak-9", pictures: [{ gap: null }] },
    ]);
    expect(decoder.decode(files.get("ostali-prilozi/001/slike/001.png")!)).toBe("slika-c");
  });

  it("refuses a version of an unknown work or of shared work", async () => {
    const c = await contents();
    const refused = { status: "refused", reason: "version_without_work" };
    const unknown = { ...c, versions: [version(1, { documentId: "demo-tudi-rad" })] };
    expect(await buildOwnWorksPackage(unknown, withFiles)).toEqual(refused);
    const team = { holder: true, submissionLeftOut: false };
    const shared = { ...c, works: [{ ...c.works[0]!, team }, c.works[1]!], versions: [version(1)] };
    expect(await buildOwnWorksPackage(shared, withFiles)).toEqual(refused);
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
