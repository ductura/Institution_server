// NF-PORTFELJ (prenosivi-portfelj-procesa, Daniel 8. 12. 2026.): the files of
// the student's process portfolio across the whole study, beside the portable
// records it carries. Pure: the bytes of each record (SRV-1312, already built
// and checked by its builder) and what the archive says of its work go in;
// out come manifest.json, europass.json, dodatak-diplomi.txt and
// procitaj-me.txt, in a fixed order, so the same selection gives the same
// bytes.
//
// What the package proves comes from the records alone: each one holds the
// receipt signed with the institution's key (and the daily root with its
// Merkle proof once the day is closed) and is checked offline with
// scripts/evidence-verify --record. manifest.json binds every file by its
// SHA-256 (D-173); it is the student's own selection and is not signed by the
// institution, which never sees it. `verifyProcessPortfolio` checks the
// manifest against the files without network or database.
import { createHash } from "node:crypto";

import { canonicalizeJcs } from "../forensics/index.ts";

export const PROCESS_PORTFOLIO_FORMAT = "ductura.process-portfolio.v1" as const;
export const PROCESS_PORTFOLIO_EUROPASS_FORMAT = "ductura.process-portfolio.europass.v1" as const;
export const PROCESS_PORTFOLIO_FILENAME = "portfelj-procesa.zip" as const;
export const PROCESS_PORTFOLIO_FILES = {
  manifest: "manifest.json",
  europass: "europass.json",
  supplement: "dodatak-diplomi.txt",
  notice: "procitaj-me.txt",
} as const;

/** The path of the n-th record (1-based) in the portfolio. */
export const portfolioRecordPath = (index: number): string =>
  `radovi/${String(index).padStart(2, "0")}/prenosivi-zapis.zip`;

export type PortfolioEvidenceRecord = "continuous" | "with_gaps";

/** One work of the portfolio: the archive's words, the signed receipt's facts and the record's bytes. */
export type PortfolioEntry = {
  readonly courseName: string;
  /** As `2026/2027`. */
  readonly academicYear: string;
  readonly assignmentTitle: string;
  readonly workKind: "text" | "slides" | "spreadsheet";
  readonly submissionId: string;
  /** The receipt's requestedAt and signedAt (ISO 8601, UTC). */
  readonly submittedAt: string;
  readonly signedAt: string;
  readonly afterDeadline: boolean;
  readonly evidenceRecord: PortfolioEvidenceRecord;
  readonly artifactSha256: string;
  readonly receiptDigestSha256: string;
  /** The portable record exactly as student.portable-record.get gives it. */
  readonly record: Uint8Array;
};

/** The words of the portfolio, from the catalogue (locales, `evidenceExport.portfolio`). */
export type PortfolioLabels = {
  readonly notice: {
    readonly contents: string;
    readonly owner: string;
    readonly notIncluded: string;
    readonly signatures: string;
    readonly check: string;
  };
  readonly evidenceRecord: Readonly<Record<PortfolioEvidenceRecord, string>>;
  /** With {course}, {year}, {date} and {record}. */
  readonly europassDescription: string;
  readonly supplementHeading: string;
  /** With {year}, {course}, {title}, {date}, {record} and {sha256}. */
  readonly supplementLine: string;
};

export type PortfolioFile = { readonly name: string; readonly data: Uint8Array };

type ManifestFile = { name: string; size: number; sha256: string };
type ManifestWork = {
  record: string;
  submissionId: string;
  courseName: string;
  academicYear: string;
  assignmentTitle: string;
  workKind: PortfolioEntry["workKind"];
  submittedAt: string;
  signedAt: string;
  afterDeadline: boolean;
  evidenceRecord: PortfolioEvidenceRecord;
  artifactSha256: string;
  receiptDigestSha256: string;
};
export type ProcessPortfolioManifest = {
  format: typeof PROCESS_PORTFOLIO_FORMAT;
  works: ManifestWork[];
  files: ManifestFile[];
};

const encoder = new TextEncoder();
const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** `{name}` placeholders replaced by `values`; an unknown name stays as it is. */
function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{([a-z0-9]+)\}/giu, (whole, name: string) =>
    Object.hasOwn(values, name) ? values[name]! : whole,
  );
}

const dayOf = (instant: string) => instant.slice(0, 10);

/** The files of the portfolio, manifest first, then the records in order, then the readable files. */
export function buildProcessPortfolioFiles(
  entries: readonly PortfolioEntry[],
  labels: PortfolioLabels,
): PortfolioFile[] {
  if (entries.length === 0) throw new Error("a portfolio holds at least one work");
  const works: ManifestWork[] = entries.map((entry, i) => ({
    record: portfolioRecordPath(i + 1),
    submissionId: entry.submissionId,
    courseName: entry.courseName,
    academicYear: entry.academicYear,
    assignmentTitle: entry.assignmentTitle,
    workKind: entry.workKind,
    submittedAt: entry.submittedAt,
    signedAt: entry.signedAt,
    afterDeadline: entry.afterDeadline,
    evidenceRecord: entry.evidenceRecord,
    artifactSha256: entry.artifactSha256,
    receiptDigestSha256: entry.receiptDigestSha256,
  }));

  const europass = canonicalizeJcs({
    format: PROCESS_PORTFOLIO_EUROPASS_FORMAT,
    // Europass profile, section "Projects": one entry per work, its evidence beside it.
    section: "projects",
    entries: entries.map((entry, i) => ({
      title: entry.assignmentTitle,
      organisation: entry.courseName,
      academicYear: entry.academicYear,
      date: dayOf(entry.signedAt),
      description: fill(labels.europassDescription, {
        course: entry.courseName,
        year: entry.academicYear,
        date: dayOf(entry.signedAt),
        record: labels.evidenceRecord[entry.evidenceRecord],
      }),
      evidence: {
        file: works[i]!.record,
        submissionId: entry.submissionId,
        artifactSha256: entry.artifactSha256,
        receiptDigestSha256: entry.receiptDigestSha256,
      },
    })),
  });

  const supplement = [
    labels.supplementHeading,
    "",
    ...entries.map((entry) =>
      fill(labels.supplementLine, {
        year: entry.academicYear,
        course: entry.courseName,
        title: entry.assignmentTitle,
        date: dayOf(entry.signedAt),
        record: labels.evidenceRecord[entry.evidenceRecord],
        sha256: entry.artifactSha256,
      }),
    ),
  ].join("\n");

  const { contents, owner, notIncluded, signatures, check } = labels.notice;
  const notice = [contents, owner, notIncluded, signatures, check].join("\n\n");

  const others: PortfolioFile[] = [
    ...entries.map((entry, i) => ({ name: works[i]!.record, data: entry.record })),
    { name: PROCESS_PORTFOLIO_FILES.europass, data: encoder.encode(europass) },
    { name: PROCESS_PORTFOLIO_FILES.supplement, data: encoder.encode(`${supplement}\n`) },
    { name: PROCESS_PORTFOLIO_FILES.notice, data: encoder.encode(`${notice}\n`) },
  ];
  const manifest: ProcessPortfolioManifest = {
    format: PROCESS_PORTFOLIO_FORMAT,
    works,
    files: others.map(({ name, data }) => ({
      name,
      size: data.byteLength,
      sha256: sha256Hex(data),
    })),
  };
  return [
    { name: PROCESS_PORTFOLIO_FILES.manifest, data: encoder.encode(canonicalizeJcs(manifest)) },
    ...others,
  ];
}

export type ProcessPortfolioCheck =
  | {
      readonly ok: true;
      /** The record paths, in the manifest's order; each is checked with evidence-verify --record. */
      readonly records: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason:
        | "manifest_missing"
        | "manifest_malformed"
        | "file_missing"
        | "file_mismatch"
        | "file_unlisted"
        | "record_unlisted";
    };

const SHA256 = /^[0-9a-f]{64}$/u;

function manifestOf(bytes: Uint8Array): ProcessPortfolioManifest | null {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(bytes).toString("utf8"));
    // Its own JCS byte for byte, as it was written: a reordered or reformatted
    // manifest, or bytes that are not UTF-8, are not this one.
    if (!Buffer.from(canonicalizeJcs(value), "utf8").equals(Buffer.from(bytes))) return null;
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { format, works, files } = value as Record<string, unknown>;
  if (format !== PROCESS_PORTFOLIO_FORMAT || !Array.isArray(works) || !Array.isArray(files)) {
    return null;
  }
  const fileOk = (file: unknown) => {
    if (typeof file !== "object" || file === null) return false;
    const { name, size, sha256 } = file as Record<string, unknown>;
    return (
      typeof name === "string" &&
      Number.isSafeInteger(size) &&
      (size as number) >= 0 &&
      typeof sha256 === "string" &&
      SHA256.test(sha256)
    );
  };
  const workOk = (work: unknown) =>
    typeof work === "object" &&
    work !== null &&
    typeof (work as Record<string, unknown>).record === "string";
  if (works.length === 0 || !works.every(workOk) || !files.every(fileOk)) return null;
  return value as ProcessPortfolioManifest;
}

/**
 * The offline check of the unpacked portfolio (name to bytes): the manifest is
 * its own JCS of the v1 format, every file it names is there with its size and
 * SHA-256, no other file is there, and every work's record is a named file.
 */
export function verifyProcessPortfolio(
  files: ReadonlyMap<string, Uint8Array>,
): ProcessPortfolioCheck {
  const bytes = files.get(PROCESS_PORTFOLIO_FILES.manifest);
  if (bytes === undefined) return { ok: false, reason: "manifest_missing" };
  const manifest = manifestOf(bytes);
  if (manifest === null) return { ok: false, reason: "manifest_malformed" };
  const listed = new Set<string>([PROCESS_PORTFOLIO_FILES.manifest]);
  for (const { name, size, sha256 } of manifest.files) {
    const data = files.get(name);
    if (data === undefined) return { ok: false, reason: "file_missing" };
    if (data.byteLength !== size || sha256Hex(data) !== sha256) {
      return { ok: false, reason: "file_mismatch" };
    }
    listed.add(name);
  }
  for (const name of files.keys()) {
    if (!listed.has(name)) return { ok: false, reason: "file_unlisted" };
  }
  const records = manifest.works.map((work) => work.record);
  if (
    records.some((record) => !listed.has(record) || record === PROCESS_PORTFOLIO_FILES.manifest)
  ) {
    return { ok: false, reason: "record_unlisted" };
  }
  return { ok: true, records };
}
