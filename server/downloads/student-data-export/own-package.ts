// NF-S-IZVOZ-SVE-SRV: the package of ALL own works of one signed-in student,
// one deterministic ZIP (stored entries, a fixed timestamp, names in a fixed
// order). The worker reads the data; this builder only arranges it. Per work:
// each submitted revision as its exact text, a DOCX, a PDF when a converter is
// given, the portable record (the same bytes student.portable-record.get
// gives) and the confirmed declaration; for a work never submitted, only its
// last saved version and the evidence segments with their receipts. TEH-140:
// also everything the person put into the work, their pictures, drawings and
// research attachments, and every saved version of an individual work
// (own-contents.ts). A version has its time to the minute; nothing says how
// much it changed or how it was written.
// A team's shared document (C-23): the shared text and the person's own
// contribution. Its evidence is always listed, but a segment another member
// wrote is only its hash, which the chain of the person's own receipts needs.
// What is left out for that reason is a named gap in the manifest; so is the
// history of the shared text, which the others wrote too.
// The DOCX and PDF print the citations in the style of the work, as its own
// export does (D-332): a submission in the style of its moment, a last version
// in that of now. A submission under a version of the printing this code does
// not know has neither file, only its exact text (DAN-1684).
// Nothing here reads a clock, the network or a database; the PDF converter and
// the storage of uploaded files are injected. A missing file is a named gap in the manifest, never a failure.
import { createHash } from "node:crypto";

import {
  isKnownPrintVersion,
  type PrintedStyleId,
  type SubmissionElement,
  type SubmissionTitles,
  type WorkFields,
} from "../../domain/index.ts";
import { renderWorkDocx, writeZip, type ExportLabels, type ZipEntry } from "../export/index.ts";
import type { ConvertDocx } from "../export/pdf/index.ts";
import {
  buildPortableRecord,
  PENDING_DAILY_ROOT,
  type PortableRecordSource,
} from "../portable-record/index.ts";

import {
  assignmentsWithFiles,
  OWN_WORKS_FILES_MAX_BYTES,
  ownWorksFilesOf,
  ownWorksFileWriter,
  ownWorksHistoryOf,
  type OwnWorksFiles,
  type OwnWorksFileStorage,
  type OwnWorksVersion,
} from "./own-contents.ts";
import type { PackageNote, StudentDataExportLabels } from "./package.ts";

/**
 * v2 added the shared document of a team: `sharedWork` and `evidenceFile` of a
 * work, and segments of other members in evidencija.json. A v1 package stays
 * readable: its evidencija.json is the same form without such segments.
 * v3 added `pictures`, `drawings`, `researchAttachments` and `history` of a
 * work, and `filesWithoutWork` of the package.
 */
export const OWN_WORKS_EXPORT_FORMAT = "ductura-own-works-export-v3";

export type OwnWorksKey = {
  keyId: string;
  keyVersion: string;
  evidenceDomainId: string;
  keyBase64Url: string;
  validFrom: string;
  validTo: string | null;
  revokedAt: string | null;
}; // instants are canonical ISO "YYYY-MM-DDTHH:mm:ss.sssZ"; purpose is always "receipt"
/** Under what the DOCX and PDF of a text are printed. */
export type OwnWorksPrint = {
  citationStyle: PrintedStyleId;
  /** null when the submission recorded none that can be read. */
  printVersion: number | null;
  /** What the fields "title" and "mentor" of the text print. */
  fields: WorkFields;
};
export type OwnWorksSubmission = {
  submissionId: string;
  documentId: string;
  assignmentId: string;
  revision: number;
  requestedAt: string;
  artifactSha256: string;
  body: string;
  print: OwnWorksPrint;
  receipt: { payload: string; payloadDigestSha256: string; signature: unknown } | null;
  confirmationCode: string | null;
  /** What it was made of; null when no list is stored. */
  elements: readonly SubmissionElement[] | null;
  /** The titles it went in under, printed on its receipt; null for a submission from before them. */
  titles: SubmissionTitles | null;
};
export type OwnWorksDeclaration = {
  documentId: string;
  revision: number;
  payload: string;
  contentSha256: string;
}; // payload = the confirmed declaration's stored JCS text
export type OwnWorksEvidenceSegment = {
  segmentHash: string;
  /** False for a segment another member of the team wrote; it never has a receipt here. */
  own: boolean;
  receipt: { payload: string; signature: unknown } | null;
};
export type OwnWork = {
  workId: string;
  workKind: string;
  assignmentId: string;
  assignmentTitle: string;
  courseName: string;
  academicYear: string;
  latest: { revision: number; body: string; savedAt: string } | null;
  /** Set for a team's shared document; `submissionLeftOut`: a standing submission made without the person. */
  team: { holder: boolean; submissionLeftOut: boolean } | null;
  print: OwnWorksPrint;
  evidence: {
    evidencePackageId: string;
    evidenceDomainId: string;
    segments: readonly OwnWorksEvidenceSegment[];
  } | null;
};
export type OwnWorksPackageContents = {
  works: readonly OwnWork[];
  submissions: readonly OwnWorksSubmission[];
  declarations: readonly OwnWorksDeclaration[];
  notes: readonly PackageNote[];
  keys: readonly OwnWorksKey[];
  /** The saved versions of the individual works. */
  versions: readonly OwnWorksVersion[];
} & OwnWorksFiles;
export type OwnWorksPackageOptions = {
  origin: string;
  receiptLabels: StudentDataExportLabels;
  docxLabels: ExportLabels;
  convertPdf: ConvertDocx | null;
  readme: string;
  /** Said in the readme of every work with a text that cannot be printed now (DAN-1684). */
  notPrinted: string;
  /** null: no storage of uploaded files is configured, each is a named gap. */
  files: OwnWorksFileStorage | null;
  /** The limit of the uploaded files in bytes; OWN_WORKS_FILES_MAX_BYTES when not given. */
  maxFileBytes?: number;
};

export type OwnWorksPackageRefusal =
  | "submission_without_work"
  | "version_without_work"
  | "declaration_malformed"
  | "evidence_malformed";

export type OwnWorksPackageBuild =
  | {
      readonly status: "built";
      readonly bytes: Uint8Array;
      /** Lowercase hex SHA-256 of `bytes`. */
      readonly sha256: string;
      /** The names in the ZIP, in order. */
      readonly names: readonly string[];
    }
  | { readonly status: "refused"; readonly reason: OwnWorksPackageRefusal };

export const OWN_WORKS_FILES = {
  readme: "procitaj-me.txt",
  keys: "kljucevi-potvrda.json",
  notes: "biljeske.json",
  manifest: "manifest.json",
} as const;

const PRINT_VERSION_UNKNOWN = "print_version_unknown";
const NO_FILES: OwnWorksFiles = { pictures: [], drawings: [], researchAttachments: [] };

const encoder = new TextEncoder();
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const json = (value: unknown) => encoder.encode(`${JSON.stringify(value, null, 2)}\n`);
const compare = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
/** Code-point order, the same on every machine (no locale collation). */
const byKey =
  <T>(key: (value: T) => string) =>
  (a: T, b: T) =>
    compare(key(a), key(b));
const pad = (n: number, width: number) => String(n).padStart(width, "0");

/** The text's file: JSON when the stored body is a JSON object (the editor's document), plain text otherwise. */
function textFileOf(body: string, stem: string): string {
  try {
    const value: unknown = JSON.parse(body);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return `${stem}.json`;
  } catch {
    // plain text
  }
  return `${stem}.txt`;
}

function parsed(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** The keyId and keyVersion a stored signature names, or null. */
function signatureKeyOf(signature: unknown): { keyId: string; keyVersion: string } | null {
  if (typeof signature !== "object" || signature === null) return null;
  const { keyId, keyVersion } = signature as Record<string, unknown>;
  return typeof keyId === "string" && typeof keyVersion === "string" ? { keyId, keyVersion } : null;
}

const instantsOf = (key: OwnWorksKey) => ({
  keyId: key.keyId,
  keyVersion: key.keyVersion,
  evidenceDomainId: key.evidenceDomainId,
  keyBase64Url: key.keyBase64Url,
  validFrom: key.validFrom,
  validTo: key.validTo,
  revokedAt: key.revokedAt,
});

/** The key as the portable record's source takes it. */
function recordKeyOf(key: OwnWorksKey): PortableRecordSource["key"] {
  return {
    algorithm: "Ed25519",
    keyId: key.keyId,
    keyVersion: key.keyVersion,
    encoding: "spki-der",
    keyBase64Url: key.keyBase64Url,
    evidenceDomainId: key.evidenceDomainId,
    purpose: "receipt",
    validFrom: key.validFrom,
    validTo: key.validTo,
    revokedAt: key.revokedAt,
  };
}

/** evidencija.json of a work, or null when a stored receipt is not JSON. */
function evidenceFileOf(work: OwnWork, evidence: NonNullable<OwnWork["evidence"]>) {
  const segments: unknown[] = [];
  for (const { segmentHash, own, receipt } of evidence.segments) {
    if (!own) {
      segments.push({ segmentHash, otherMember: true });
      continue;
    }
    if (receipt === null) {
      segments.push({ segmentHash, receipt: null });
      continue;
    }
    const payload = parsed(receipt.payload);
    if (!payload.ok) return null;
    segments.push({
      segmentHash,
      receipt: { payload: payload.value, signature: receipt.signature },
    });
  }
  return json({
    documentId: work.workId,
    evidencePackageId: evidence.evidencePackageId,
    evidenceDomainId: evidence.evidenceDomainId,
    segments,
  });
}

type Files = { entries: ZipEntry[]; names: string[]; gaps: string[] };

function add(files: Files, name: string, data: Uint8Array): void {
  files.entries.push({ name, data });
  files.names.push(name.slice(name.lastIndexOf("/") + 1));
}

async function addDocxAndPdf(
  files: Files,
  folder: string,
  version: { body: string; revision: number; savedAt: string },
  print: OwnWorksPrint,
  stem: string,
  options: OwnWorksPackageOptions,
  withPdf: boolean,
): Promise<void> {
  if (!isKnownPrintVersion(print.printVersion)) {
    files.gaps.push(PRINT_VERSION_UNKNOWN);
    return;
  }
  const docx = renderWorkDocx({
    ...version,
    labels: options.docxLabels,
    citations: { kind: "styled", style: print.citationStyle },
    fields: print.fields,
  });
  if (docx.status === "unreadable") {
    files.gaps.push("docx_unreadable");
    return;
  }
  add(files, `${folder}/${stem}.docx`, docx.bytes);
  if (!withPdf) return;
  if (options.convertPdf === null) {
    files.gaps.push("pdf_converter_missing");
    return;
  }
  try {
    const pdf = await options.convertPdf(Buffer.from(docx.bytes), "plain");
    add(files, `${folder}/${stem}.pdf`, Uint8Array.from(pdf));
  } catch {
    files.gaps.push("pdf_failed");
  }
}

export async function buildOwnWorksPackage(
  contents: OwnWorksPackageContents,
  options: OwnWorksPackageOptions,
): Promise<OwnWorksPackageBuild> {
  const works = [...contents.works].sort((a, b) => {
    if (a.academicYear !== b.academicYear) return compare(b.academicYear, a.academicYear);
    return (
      compare(a.courseName, b.courseName) ||
      compare(a.assignmentTitle, b.assignmentTitle) ||
      compare(a.workId, b.workId)
    );
  });
  const known = new Set(works.map((work) => work.workId));
  if (contents.submissions.some((s) => !known.has(s.documentId))) {
    return { status: "refused", reason: "submission_without_work" };
  }
  const individual = new Set(works.filter((w) => w.team === null).map((w) => w.workId));
  if (contents.versions.some((v) => !individual.has(v.documentId))) {
    return { status: "refused", reason: "version_without_work" };
  }
  const keys = [...contents.keys].sort(byKey((k) => `${k.keyId}\u0000${k.keyVersion}`));

  const all: ZipEntry[] = [];
  const listed: unknown[] = [];
  const put = ownWorksFileWriter(
    all,
    options.files,
    options.maxFileBytes ?? OWN_WORKS_FILES_MAX_BYTES,
  );
  const assignments = new Set(assignmentsWithFiles(contents));
  const readme = [options.readme];
  for (const [index, work] of works.entries()) {
    const folder = `radovi/${pad(index + 1, 3)}`;
    all.push({
      name: `${folder}/rad.json`,
      data: json({
        workId: work.workId,
        workKind: work.workKind,
        assignmentId: work.assignmentId,
        assignmentTitle: work.assignmentTitle,
        courseName: work.courseName,
        academicYear: work.academicYear,
      }),
    });
    const submissions = contents.submissions
      .filter((s) => s.documentId === work.workId)
      .sort(byKey((s) => `${s.requestedAt} ${s.submissionId}`));
    const listedSubmissions: { readonly gaps: readonly string[]; [fact: string]: unknown }[] = [];
    for (const [at, submission] of submissions.entries()) {
      const sub = `${folder}/predaja-${pad(at + 1, 2)}`;
      const files: Files = { entries: [], names: [], gaps: [] };
      add(
        files,
        `${sub}/${textFileOf(submission.body, "predani-tekst")}`,
        encoder.encode(submission.body),
      );
      await addDocxAndPdf(
        files,
        sub,
        { body: submission.body, revision: submission.revision, savedAt: submission.requestedAt },
        submission.print,
        "rad",
        options,
        true,
      );
      if (submission.receipt === null) {
        files.gaps.push("receipt_pending");
      } else {
        const named = signatureKeyOf(submission.receipt.signature);
        const key =
          named === null
            ? undefined
            : keys.find((k) => k.keyId === named.keyId && k.keyVersion === named.keyVersion);
        if (key === undefined) {
          files.gaps.push("portable_record_unavailable:key_missing");
        } else {
          const built = await buildPortableRecord({
            submissionId: submission.submissionId,
            source: {
              receiptPayload: submission.receipt.payload,
              payloadDigestSha256: submission.receipt.payloadDigestSha256,
              signature: submission.receipt.signature,
              key: recordKeyOf(key),
              text: submission.body,
            },
            dailyRoot: PENDING_DAILY_ROOT,
            origin: options.origin,
            labels: options.receiptLabels,
            confirmationCode: submission.confirmationCode,
            elements: submission.elements,
            titles: submission.titles,
          });
          if (built.status === "built") add(files, `${sub}/prenosivi-zapis.zip`, built.bytes);
          else files.gaps.push(`portable_record_unavailable:${built.reason}`);
        }
      }
      const declaration = contents.declarations.find(
        (d) => d.documentId === submission.documentId && d.revision === submission.revision,
      );
      if (declaration !== undefined) {
        const payload = parsed(declaration.payload);
        if (!payload.ok) return { status: "refused", reason: "declaration_malformed" };
        add(
          files,
          `${sub}/izjava.json`,
          json({ payload: payload.value, contentSha256: declaration.contentSha256 }),
        );
      } else if (work.team !== null && !work.team.holder) {
        // The answers are of the member who submitted.
        files.gaps.push("declaration_of_other_member");
      }
      all.push(...files.entries);
      listedSubmissions.push({
        folder: sub,
        submissionId: submission.submissionId,
        revision: submission.revision,
        submittedAt: submission.requestedAt,
        files: [...files.names].sort(compare),
        gaps: files.gaps,
      });
    }

    let latestVersion: { revision: number; files: string[] } | null = null;
    const workGaps: string[] = [];
    if (submissions.length === 0) {
      const files: Files = { entries: [], names: [], gaps: workGaps };
      if (work.latest === null) {
        // A person who is no longer a member keeps their evidence, not the shared text.
        workGaps.push(work.team === null ? "no_saved_version" : "shared_text_not_included");
      } else {
        add(
          files,
          `${folder}/${textFileOf(work.latest.body, "zadnja-verzija")}`,
          encoder.encode(work.latest.body),
        );
        await addDocxAndPdf(
          files,
          folder,
          work.latest,
          work.print,
          "zadnja-verzija",
          options,
          false,
        );
      }
      all.push(...files.entries);
      if (work.latest !== null)
        latestVersion = { revision: work.latest.revision, files: [...files.names].sort(compare) };
    }
    let evidenceFile: string | null = null;
    if (work.evidence !== null && (work.team !== null || submissions.length === 0)) {
      const data = evidenceFileOf(work, work.evidence);
      if (data === null) return { status: "refused", reason: "evidence_malformed" };
      evidenceFile = "evidencija.json";
      all.push({ name: `${folder}/${evidenceFile}`, data });
      if (work.evidence.segments.some((segment) => !segment.own))
        workGaps.push("segments_of_other_members");
    }
    const history = ownWorksHistoryOf(
      contents.versions.filter((v) => v.documentId === work.workId),
      folder,
      all,
      textFileOf,
    );
    if (work.team !== null) workGaps.push("history_of_shared_work");
    // Two works of one assignment share its files: they are under the first.
    const files = await ownWorksFilesOf(
      assignments.delete(work.assignmentId) ? contents : NO_FILES,
      work.assignmentId,
      folder,
      put,
    );
    if (work.team?.submissionLeftOut === true) workGaps.push("submission_without_this_person");
    if ([...workGaps, ...listedSubmissions.flatMap((s) => s.gaps)].includes(PRINT_VERSION_UNKNOWN))
      readme.push(`${folder}: ${options.notPrinted}`);
    listed.push({
      folder,
      workId: work.workId,
      workKind: work.workKind,
      assignmentId: work.assignmentId,
      assignmentTitle: work.assignmentTitle,
      courseName: work.courseName,
      academicYear: work.academicYear,
      sharedWork: work.team !== null,
      submissions: listedSubmissions,
      latestVersion,
      evidenceFile,
      ...files,
      history,
      gaps: workGaps,
    });
  }

  // Files of an assignment whose text the person has not saved yet, or no longer has.
  const filesWithoutWork: unknown[] = [];
  for (const [index, assignmentId] of [...assignments].entries()) {
    const folder = `ostali-prilozi/${pad(index + 1, 3)}`;
    filesWithoutWork.push({
      folder,
      assignmentId,
      ...(await ownWorksFilesOf(contents, assignmentId, folder, put)),
    });
  }

  const notes = [...contents.notes].sort(byKey((n) => `${n.createdAt} ${n.noteId}`)).map((n) => ({
    noteId: n.noteId,
    assignmentId: n.assignmentId,
    createdAt: n.createdAt,
    text: n.text,
  }));
  all.push(
    { name: OWN_WORKS_FILES.readme, data: encoder.encode(`${readme.join("\n\n")}\n`) },
    { name: OWN_WORKS_FILES.keys, data: json({ keys: keys.map(instantsOf) }) },
    { name: OWN_WORKS_FILES.notes, data: json({ notes }) },
  );
  all.sort(byKey((entry) => entry.name));
  const manifest = {
    format: OWN_WORKS_EXPORT_FORMAT,
    works: listed,
    filesWithoutWork,
    files: all.map((entry) => ({
      name: entry.name,
      bytes: entry.data.byteLength,
      sha256: sha256(entry.data),
    })),
  };
  const entries = [{ name: OWN_WORKS_FILES.manifest, data: json(manifest) }, ...all];
  const bytes = writeZip(entries);
  return { status: "built", bytes, sha256: sha256(bytes), names: entries.map((e) => e.name) };
}
