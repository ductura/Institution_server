// NF-S-IZVOZ-SVE-SRV: the worker's reads of a person's own export of all
// their works (migrations 20261223400000, 20261227720000 and 20261228200000). Every read takes only the export id
// and answers only while that self export is approved; the person comes from
// the export row. The rows are checked here before they leave this folder; a
// row of another form makes the whole read unavailable, never a partial
// package. The submitted texts, receipts, codes and notes come from the reads
// the clerk's export already uses (index.ts), which serve any approved export.
import type { Pool } from "pg";

import {
  RECORDED_PRINT_VERSION,
  type PrintedStyleId,
  type WorkFields,
} from "../../domain/index.ts";
import { printVersionOf, type PrintVersion } from "../settings/index.ts";
import { printedStyleOf, workFieldsOf } from "../work-export/index.ts";

import { ownExportContents, type OwnExportContents } from "./own-contents.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const ACADEMIC_YEAR = /^\d{4}\/\d{4}$/;
const DOCUMENT_ID_MAX = 256;

/** Under what a text is printed: as in the work's own export (D-332, DAN-1684). */
export type OwnExportPrint = {
  citationStyle: PrintedStyleId;
  /** null when a submission recorded none that can be read. */
  printVersion: PrintVersion;
  /** What the fields "title" and "mentor" of the text print. */
  fields: WorkFields;
};
export type OwnExportKey = {
  keyId: string;
  keyVersion: string;
  evidenceDomainId: string;
  keyBase64Url: string;
  validFrom: string;
  validTo: string | null;
  revokedAt: string | null;
};
export type OwnExportWork = {
  workId: string;
  workKind: string;
  assignmentId: string;
  assignmentTitle: string;
  courseName: string;
  academicYear: string;
  /** The newest checkpoint only; null when the work has none. */
  latest: { revision: number; body: string; savedAt: string } | null;
  /** Set for a team's shared document; `submissionLeftOut`: a standing submission made without the person. */
  team: { holder: boolean; submissionLeftOut: boolean } | null;
  /** Of the submission that holds, or of now when none does. */
  print: OwnExportPrint;
  evidence: {
    evidencePackageId: string;
    evidenceDomainId: string;
    /** `own` is false for a segment another member of the team wrote: only its hash is read. */
    segments: {
      segmentHash: string;
      own: boolean;
      receipt: { payload: string; signature: unknown } | null;
    }[];
  } | null;
};
export type OwnExportSubmissionDocument = {
  submissionId: string;
  documentId: string;
  artifactSha256: string;
  /** Of the moment of the submission. */
  print: OwnExportPrint;
};
export type OwnExportDeclaration = {
  documentId: string;
  revision: number;
  payload: string;
  contentSha256: string;
};
export type OwnExportReads = {
  works: OwnExportWork[];
  submissionDocuments: OwnExportSubmissionDocument[];
  declarations: OwnExportDeclaration[];
  keys: OwnExportKey[];
} & OwnExportContents;

type Fail = { status: "unavailable" };
const FAIL: Fail = { status: "unavailable" };
type Row = Record<string, unknown>;

export type OwnStudentDataExportWorkerPort = {
  /** The approved self exports, oldest first. */
  ownToPrepare(): Promise<{ status: "ok"; exportIds: string[] } | Fail>;
  /** What only the self package reads beside the clerk's reads. */
  ownReads(exportId: string): Promise<{ status: "ok"; reads: OwnExportReads } | Fail>;
  /** approved -> ready; the link the person holds starts its 24 hours. */
  markOwnReady(
    exportId: string,
  ): Promise<{ status: "ok"; expiresAt: string } | { status: "conflict" | "unavailable" }>;
};

const iso = (column: string, name: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "${name}"`;

const WORKS_SQL = `SELECT document_id AS "workId", document_kind AS "workKind", assignment_id::text AS "assignmentId",
       title AS "assignmentTitle", course_name AS "courseName", academic_year AS "academicYear",
       latest_revision::text AS "latestRevision", latest_body AS "latestBody", ${iso("latest_saved_at", "latestSavedAt")}
  FROM app.worker_own_student_data_export_works($1::uuid)`;
const SUBMISSIONS_SQL = `SELECT submission_id::text AS "submissionId", document_id AS "documentId",
       artifact_sha256 AS "artifactSha256"
  FROM app.worker_own_student_data_export_submission_documents($1::uuid)`;
const DECLARATIONS_SQL = `SELECT document_id AS "documentId", revision::text AS revision, payload_jcs AS payload,
       content_sha256 AS "contentSha256"
  FROM app.worker_own_student_data_export_declarations($1::uuid)`;
const EVIDENCE_SQL = `SELECT document_id AS "documentId", evidence_package_id AS "packageId",
       evidence_domain_id::text AS "domainId", segment_hash AS "segmentHash", receipt_payload AS payload, signature, own
  FROM app.worker_own_student_data_export_evidence($1::uuid)`;
const TEAM_WORKS_SQL = `SELECT document_id AS "documentId", holder, submission_left_out AS "submissionLeftOut"
  FROM app.worker_own_student_data_export_team_works($1::uuid)`;
const STYLES_SQL = `SELECT s.document_id AS "documentId", s.submission_id::text AS "submissionId",
       s.citation_style AS "citationStyle", s.print_version AS "printVersion", f.title, f.mentor
  FROM app.worker_own_student_data_export_citation_styles($1::uuid) s
  LEFT JOIN app.worker_own_student_data_export_print_fields($1::uuid) f
    ON f.document_id = s.document_id AND f.submission_id IS NOT DISTINCT FROM s.submission_id`;
const KEYS_SQL = `SELECT key_id AS "keyId", key_version AS "keyVersion", evidence_domain_id::text AS "domainId",
       key_base64url AS "keyBase64Url", ${iso("valid_from", "validFrom")}, ${iso("valid_to", "validTo")},
       ${iso("revoked_at", "revokedAt")}
  FROM app.worker_own_student_data_export_keys($1::uuid)`;

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const documentId = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= DOCUMENT_ID_MAX &&
  value === value.trim() &&
  !/\p{Cc}/u.test(value);
const revisionOf = (value: unknown): number | undefined => {
  const n = Number(value);
  return typeof value === "string" && /^\d{1,16}$/.test(value) && Number.isSafeInteger(n)
    ? n
    : undefined;
};
const instantOrNull = (value: unknown): value is string | null =>
  value === null || (typeof value === "string" && INSTANT.test(value));

async function rowsOf(db: Pick<Pool, "query">, sql: string, exportId: string) {
  try {
    return (await db.query<Row>(sql, [exportId])).rows;
  } catch {
    // The driver's message can carry the connection string; nothing of it leaves.
    return undefined;
  }
}

function all<T>(rows: Row[], of: (row: Row) => T | undefined): T[] | undefined {
  const out: T[] = [];
  for (const row of rows) {
    const one = of(row);
    if (one === undefined) return undefined;
    out.push(one);
  }
  return out;
}

function workOf(row: Row): Omit<OwnExportWork, "print"> | undefined {
  if (
    !documentId(row.workId) ||
    !text(row.workKind) ||
    typeof row.assignmentId !== "string" ||
    !UUID.test(row.assignmentId) ||
    !text(row.assignmentTitle) ||
    !text(row.courseName) ||
    typeof row.academicYear !== "string" ||
    !ACADEMIC_YEAR.test(row.academicYear)
  ) {
    return undefined;
  }
  let latest: OwnExportWork["latest"];
  if (row.latestRevision === null && row.latestBody === null && row.latestSavedAt === null) {
    latest = null;
  } else {
    const revision = revisionOf(row.latestRevision);
    if (
      revision === undefined ||
      typeof row.latestBody !== "string" ||
      typeof row.latestSavedAt !== "string" ||
      !INSTANT.test(row.latestSavedAt)
    ) {
      return undefined;
    }
    latest = { revision, body: row.latestBody, savedAt: row.latestSavedAt };
  }
  return {
    workId: row.workId,
    workKind: row.workKind,
    assignmentId: row.assignmentId,
    assignmentTitle: row.assignmentTitle,
    courseName: row.courseName,
    academicYear: row.academicYear,
    latest,
    team: null,
    evidence: null,
  };
}

function keyOf(row: Row): OwnExportKey | undefined {
  if (
    !text(row.keyId) ||
    !text(row.keyVersion) ||
    typeof row.domainId !== "string" ||
    !UUID.test(row.domainId) ||
    typeof row.keyBase64Url !== "string" ||
    !BASE64URL.test(row.keyBase64Url) ||
    typeof row.validFrom !== "string" ||
    !INSTANT.test(row.validFrom) ||
    !instantOrNull(row.validTo) ||
    !instantOrNull(row.revokedAt)
  ) {
    return undefined;
  }
  return {
    keyId: row.keyId,
    keyVersion: row.keyVersion,
    evidenceDomainId: row.domainId,
    keyBase64Url: row.keyBase64Url,
    validFrom: row.validFrom,
    validTo: row.validTo,
    revokedAt: row.revokedAt,
  };
}

type Prints = { works: Map<string, OwnExportPrint>; submissions: Map<string, OwnExportPrint> };

/** The styles by work and by submission; a row twice or of another form fails the read. */
function printsOf(rows: Row[]): Prints | undefined {
  const prints: Prints = { works: new Map(), submissions: new Map() };
  for (const row of rows) {
    const { documentId: id, submissionId, citationStyle, printVersion } = row;
    if (!documentId(id) || !text(citationStyle)) return undefined;
    const ofWork = submissionId === null;
    if (!ofWork && (typeof submissionId !== "string" || !UUID.test(submissionId))) return undefined;
    const [into, key] = ofWork
      ? [prints.works, id]
      : [prints.submissions, `${submissionId as string} ${id}`];
    if (into.has(key)) return undefined;
    let version: PrintVersion;
    let fields: WorkFields;
    try {
      // A work without a submission that holds is printed as of now; a submission always has a number.
      version =
        ofWork && printVersion === null ? RECORDED_PRINT_VERSION : printVersionOf(printVersion);
      fields = workFieldsOf(row);
    } catch {
      return undefined;
    }
    into.set(key, { citationStyle: printedStyleOf(citationStyle), printVersion: version, fields });
  }
  return prints;
}

/** Marks the shared documents; a row of a work not listed or listed twice, or of another form, fails the read. */
function withTeams(works: OwnExportWork[], rows: Row[]): boolean {
  const byId = new Map(works.map((work) => [work.workId, work]));
  for (const { documentId: id, holder, submissionLeftOut } of rows) {
    const work = typeof id === "string" ? byId.get(id) : undefined;
    if (
      work === undefined ||
      work.team !== null ||
      typeof holder !== "boolean" ||
      typeof submissionLeftOut !== "boolean"
    ) {
      return false;
    }
    work.team = { holder, submissionLeftOut };
  }
  return true;
}

/** Puts each evidence row under its work; a row of a work not listed, or of another form, fails the read. */
function withEvidence(works: OwnExportWork[], rows: Row[]): boolean {
  const byId = new Map(works.map((work) => [work.workId, work]));
  for (const row of rows) {
    const work = typeof row.documentId === "string" ? byId.get(row.documentId) : undefined;
    if (
      work === undefined ||
      !text(row.packageId) ||
      typeof row.domainId !== "string" ||
      !UUID.test(row.domainId) ||
      typeof row.segmentHash !== "string" ||
      !SHA256.test(row.segmentHash) ||
      typeof row.own !== "boolean" ||
      // Another member's segment: only in a shared document, and never with a receipt.
      (!row.own && (work.team === null || row.payload !== null || row.signature !== null))
    ) {
      return false;
    }
    let receipt: { payload: string; signature: unknown } | null;
    if (row.payload === null && row.signature === null) receipt = null;
    else if (
      typeof row.payload === "string" &&
      row.signature !== null &&
      row.signature !== undefined
    )
      receipt = { payload: row.payload, signature: row.signature };
    else return false;
    if (work.evidence === null) {
      work.evidence = {
        evidencePackageId: row.packageId,
        evidenceDomainId: row.domainId,
        segments: [],
      };
    } else if (
      work.evidence.evidencePackageId !== row.packageId ||
      work.evidence.evidenceDomainId !== row.domainId
    ) {
      return false;
    }
    work.evidence.segments.push({ segmentHash: row.segmentHash, own: row.own, receipt });
  }
  return true;
}

/** The self export's port over the worker's own login (only the worker process builds it, D-71). */
export function createOwnStudentDataExportWorker(
  db: Pick<Pool, "query">,
): OwnStudentDataExportWorkerPort {
  return {
    async ownToPrepare() {
      let rows: Row[];
      try {
        rows = (
          await db.query<Row>(
            'SELECT export_id::text AS "exportId" FROM app.worker_own_student_data_exports_to_prepare()',
          )
        ).rows;
      } catch {
        return FAIL;
      }
      const exportIds = all(rows, (row) =>
        typeof row.exportId === "string" && UUID.test(row.exportId) ? row.exportId : undefined,
      );
      return exportIds === undefined ? FAIL : { status: "ok", exportIds };
    },
    async ownReads(exportId) {
      if (!UUID.test(exportId)) return FAIL;
      const [
        workRows,
        submissionRows,
        declarationRows,
        evidenceRows,
        teamRows,
        styleRows,
        keyRows,
        contents,
      ] = await Promise.all([
        rowsOf(db, WORKS_SQL, exportId),
        rowsOf(db, SUBMISSIONS_SQL, exportId),
        rowsOf(db, DECLARATIONS_SQL, exportId),
        rowsOf(db, EVIDENCE_SQL, exportId),
        rowsOf(db, TEAM_WORKS_SQL, exportId),
        rowsOf(db, STYLES_SQL, exportId),
        rowsOf(db, KEYS_SQL, exportId),
        ownExportContents(db, exportId),
      ]);
      if (
        workRows === undefined ||
        submissionRows === undefined ||
        declarationRows === undefined ||
        evidenceRows === undefined ||
        teamRows === undefined ||
        styleRows === undefined ||
        keyRows === undefined ||
        contents === undefined
      ) {
        return FAIL;
      }
      const prints = printsOf(styleRows);
      if (prints === undefined) return FAIL;
      const works = all(workRows, (row) => {
        const work = workOf(row);
        const print = work && prints.works.get(work.workId);
        return work && print && { ...work, print };
      });
      const submissionDocuments = all(submissionRows, (row) => {
        const print = prints.submissions.get(
          `${String(row.submissionId)} ${String(row.documentId)}`,
        );
        return print !== undefined &&
          typeof row.submissionId === "string" &&
          UUID.test(row.submissionId) &&
          documentId(row.documentId) &&
          typeof row.artifactSha256 === "string" &&
          SHA256.test(row.artifactSha256)
          ? {
              submissionId: row.submissionId,
              documentId: row.documentId,
              artifactSha256: row.artifactSha256,
              print,
            }
          : undefined;
      });
      const declarations = all(declarationRows, (row) => {
        const revision = revisionOf(row.revision);
        return documentId(row.documentId) &&
          revision !== undefined &&
          typeof row.payload === "string" &&
          typeof row.contentSha256 === "string" &&
          SHA256.test(row.contentSha256)
          ? {
              documentId: row.documentId,
              revision,
              payload: row.payload,
              contentSha256: row.contentSha256,
            }
          : undefined;
      });
      const keys = all(keyRows, keyOf);
      if (
        works === undefined ||
        submissionDocuments === undefined ||
        declarations === undefined ||
        keys === undefined ||
        prints.works.size !== works.length ||
        prints.submissions.size !== submissionDocuments.length ||
        !withTeams(works, teamRows) ||
        !withEvidence(works, evidenceRows) ||
        contents.versions.some((v) => !prints.works.has(v.documentId))
      ) {
        return FAIL;
      }
      return {
        status: "ok",
        reads: { works, submissionDocuments, declarations, keys, ...contents },
      };
    },
    async markOwnReady(exportId) {
      if (!UUID.test(exportId)) return FAIL;
      let rows: Row[];
      try {
        rows = (
          await db.query<Row>(
            'SELECT app.worker_mark_own_student_data_export_ready($1::uuid) AS "expiresAt"',
            [exportId],
          )
        ).rows;
      } catch (error) {
        const code = error instanceof Error && "code" in error ? error.code : undefined;
        return code === "ZD409" ? { status: "conflict" } : FAIL;
      }
      const at = rows.length === 1 ? rows[0]!.expiresAt : undefined;
      return at instanceof Date && !Number.isNaN(at.getTime())
        ? { status: "ok", expiresAt: at.toISOString() }
        : FAIL;
    },
  };
}
