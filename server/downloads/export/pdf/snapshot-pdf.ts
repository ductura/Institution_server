import { createHash } from "node:crypto";

import {
  freezeExportSnapshot,
  validateVersionedDocument,
  verifyVersionedDocumentSnapshot,
  type FacultyFormat,
  type RichDocument,
  type ExportCitations,
  type ExportCover,
  type ExportSnapshot,
  type WorkFields,
} from "../../../domain/index.ts";

import {
  A4_PAGE,
  pageSetupOf,
  renderSnapshotDocx,
  type ExportLabels,
  type PrintedFacts,
  type WorkImageLoader,
} from "../index.ts";

export type ConvertDocx = (docx: Buffer, mode: "plain" | "archive") => Promise<Buffer>;
export type VerifyPdfA = (pdf: Buffer) => Promise<{ outputSha256: string; xml: string }>;

const PART_2 = "<pdfaid:part>2</pdfaid:part>";
const LEVEL_B = "<pdfaid:conformance>B</pdfaid:conformance>";
const LEVEL_U = "<pdfaid:conformance>U</pdfaid:conformance>";

const sha256 = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");

export async function freezePdfSource(source: {
  readonly body: string;
  /** The content hash the caller holds; omitted when the bytes come straight from the database (NF-S-REPOZITORIJ-SRV). */
  readonly hash?: string;
  readonly kind: "saved" | "submitted";
  readonly cover: ExportCover;
  readonly faculty?: FacultyFormat | null;
  /** The version of our printing `faculty` is laid out under (pageSetupOf); 1 when absent. */
  readonly printVersion?: number;
  readonly expiresAt: string;
  /** How the citations of the work are printed; there is no default (DAN-1678). */
  readonly citations: ExportCitations;
  /** ED-POB-115: "none" leaves out the colors of the marker. */
  readonly highlights?: "none";
  /** What the fields "title" and "mentor" print, from the reader of the export's format. */
  readonly fields?: WorkFields;
}): Promise<ExportSnapshot | null> {
  let document: RichDocument;
  let versionId: string;
  if (source.hash === undefined) {
    // The text of a stored version straight from the database, as renderWorkDocx reads it.
    let stored: unknown;
    try {
      stored = JSON.parse(source.body);
    } catch {
      return null;
    }
    const checked = validateVersionedDocument(stored);
    if (!checked.ok) return null;
    // Older versions use the subset already handled by the shared DOCX projection.
    document = checked.doc as RichDocument;
    versionId = sha256(source.body);
  } else {
    const verified = await verifyVersionedDocumentSnapshot(Buffer.from(source.body, "utf8"));
    if (!verified.ok || verified.sha256 !== source.hash) return null;
    // Older work has the same exportable blocks (as in the Merlin writer).
    document = verified.document as RichDocument;
    versionId = source.hash;
  }
  return freezeExportSnapshot({
    document,
    versionId,
    kind: source.kind,
    cover: { ...source.cover, ...document.cover },
    pageSetup:
      source.faculty === undefined
        ? A4_PAGE
        : pageSetupOf(source.faculty, "preview", source.printVersion),
    expiresAt: source.expiresAt,
    citations: source.citations,
    ...(source.highlights === undefined ? {} : { highlights: source.highlights }),
    ...(source.fields === undefined ? {} : { fields: source.fields }),
  });
}

function reportPasses(xml: string): boolean {
  if (/<!|<\?[^x]/u.test(xml)) return false;
  const reports = [...xml.matchAll(/<validationReport\b([^>]+)>([\s\S]*?)<\/validationReport>/gu)];
  if (reports.length !== 1 || (xml.match(/<validationReport\b/gu) ?? []).length !== 1) return false;
  const attributes = reports[0]![1]!;
  const checks = reports[0]![2]!;
  return (
    /(?:^|\s)isCompliant="true"(?:\s|$)/u.test(attributes) &&
    /(?:^|\s)jobEndStatus="normal"(?:\s|$)/u.test(attributes) &&
    /(?:^|\s)profileName="PDF\/A-2U validation profile"(?:\s|$)/iu.test(attributes) &&
    (attributes.match(/\bisCompliant\s*=/gu) ?? []).length === 1 &&
    (attributes.match(/\bprofileName\s*=/gu) ?? []).length === 1 &&
    (checks.match(/<details\b/gu) ?? []).length === 1 &&
    /<details\b[^>]+\bfailedRules="0"[^>]*>/u.test(checks)
  );
}

/** The one-byte XMP adjustment proven by the spike, subject to checking those exact bytes. */
function candidate2u(pdf: Buffer): Buffer {
  const source = pdf.toString("latin1");
  if (source.split(PART_2).length !== 2 || source.split(LEVEL_B).length !== 2) {
    throw new Error("Unexpected PDF/A identification");
  }
  return Buffer.from(source.replace(LEVEL_B, LEVEL_U), "latin1");
}

export async function createSnapshotPdf(
  snapshot: ExportSnapshot,
  labels: ExportLabels,
  convert: ConvertDocx,
  verify?: VerifyPdfA,
  load?: WorkImageLoader,
  facts?: PrintedFacts,
) {
  const { bytes, converterBytes } = await renderSnapshotDocx(
    snapshot,
    labels,
    load,
    undefined,
    "matrix",
    undefined,
    undefined,
    facts,
  );
  const docx = Buffer.from(bytes);
  const input = converterBytes && !docx.equals(converterBytes) ? Buffer.from(converterBytes) : docx;
  if (verify !== undefined) {
    try {
      const pdf = candidate2u(await convert(input, "archive"));
      const outputSha256 = sha256(pdf);
      const report = await verify(Buffer.from(pdf));
      if (report.outputSha256 === outputSha256 && reportPasses(report.xml)) {
        return {
          pdf,
          docx,
          format: "pdfa-2u",
          outputSha256,
          reportHash: sha256(report.xml),
        } as const;
      }
    } catch {
      // The unverified candidate is discarded, including its XMP identification.
    }
  }
  const pdf = await convert(input, "plain");
  return { pdf, docx, format: "pdf", outputSha256: sha256(pdf), reportHash: null } as const;
}
