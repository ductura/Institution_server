// EVID-DNEVNI-ZIG: the worker's read of the evidence log for the daily
// checkpoint job. The log is the submission receipts of the institution of the
// worker's evidence domain (D-92, D-93): one entry per receipt, the submission
// id, the signing time cut to the millisecond and the SHA-256 of the receipt
// payload, exactly as the portable record names an entry
// (submissionLogEntry of server/downloads/portable-record). The database gives
// the signing time to the microsecond, as the payload's `signedAt` holds it;
// it is cut here, as the portable record cuts it.
//
// Both reads go through SECURITY DEFINER functions the worker login alone may
// run (app.worker_evidence_domain_institution and
// app.worker_evidence_log_entries); the evidence domain is the worker's
// configuration, never a request field. An answer of another shape is refused
// whole, never cut short, and no fault carries driver text.
import { isEvidenceDomainId } from "../../domain/index.ts";

import type { DailyRootEntriesReader } from "./job.ts";

/** One statement on the worker's connection; rows come back as objects. */
export type WorkerEvidenceLogQuery = (
  text: string,
  values: readonly unknown[],
) => Promise<{ rows: readonly unknown[] }>;

export type EvidenceLogSourceFault = "log_request_invalid" | "log_unavailable" | "log_row_invalid";

/** A read of the log that could not be taken whole; the message is the code. */
export class EvidenceLogSourceError extends Error {
  readonly code: EvidenceLogSourceFault;
  constructor(code: EvidenceLogSourceFault) {
    super(code);
    this.name = "EvidenceLogSourceError";
    this.code = code;
  }
}

export type EvidenceDomainInstitution =
  | { status: "found"; institutionId: string }
  /** No such evidence domain: the worker's configuration names none of the database's. */
  | { status: "none" }
  | { status: "unavailable"; reason: EvidenceLogSourceFault };

export type WorkerEvidenceLogSource = {
  /** The institution whose log the worker's evidence domain belongs to. */
  institution(): Promise<EvidenceDomainInstitution>;
  /** The entries accepted in [from, to); throws EvidenceLogSourceError when it cannot read them whole. */
  readEntries: DailyRootEntriesReader;
};

// camelCase aliases, so no snake_case name reaches this code (CODE_STYLE 9).
const INSTITUTION_SQL =
  'SELECT app.worker_evidence_domain_institution($1::uuid)::text AS "institutionId"';
const ENTRIES_SQL =
  'SELECT receipt_id::text AS "receiptId", accepted_at AS "acceptedAt", digest AS "digest"' +
  " FROM app.worker_evidence_log_entries($1::uuid, $2::timestamptz, $3::timestamptz)";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;
/** The database's spelling of the signing time: UTC to the microsecond. */
const MICRO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u;

const exactKeys = (row: unknown, keys: readonly string[]): row is Record<string, unknown> =>
  typeof row === "object" &&
  row !== null &&
  !Array.isArray(row) &&
  Object.keys(row).length === keys.length &&
  keys.every((key) => Object.hasOwn(row, key));

const validDate = (value: unknown): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());

/** The log entry of one row, or null for a row of another shape. */
function entryOf(row: unknown): { receiptId: string; acceptedAt: string; digest: string } | null {
  if (!exactKeys(row, ["receiptId", "acceptedAt", "digest"])) return null;
  const { receiptId, acceptedAt, digest } = row;
  if (
    typeof receiptId !== "string" ||
    !UUID.test(receiptId) ||
    typeof acceptedAt !== "string" ||
    !MICRO_INSTANT.test(acceptedAt) ||
    typeof digest !== "string" ||
    !SHA256_HEX.test(digest)
  )
    return null;
  // Cut to the millisecond, as the log orders entries (submissionLogEntry).
  return { receiptId, acceptedAt: `${acceptedAt.slice(0, 23)}Z`, digest };
}

export function createWorkerEvidenceLogSource(options: {
  query: WorkerEvidenceLogQuery;
  evidenceDomainId: string;
}): WorkerEvidenceLogSource {
  const { query, evidenceDomainId } = options;

  async function rowsOf(text: string, values: readonly unknown[]): Promise<readonly unknown[]> {
    let rows: unknown;
    try {
      rows = (await query(text, values))?.rows;
    } catch {
      throw new EvidenceLogSourceError("log_unavailable");
    }
    if (!Array.isArray(rows)) throw new EvidenceLogSourceError("log_row_invalid");
    return rows;
  }

  return {
    async institution() {
      if (!isEvidenceDomainId(evidenceDomainId))
        return { status: "unavailable", reason: "log_request_invalid" };
      let rows: readonly unknown[];
      try {
        rows = await rowsOf(INSTITUTION_SQL, [evidenceDomainId]);
      } catch (error) {
        return {
          status: "unavailable",
          reason: error instanceof EvidenceLogSourceError ? error.code : "log_unavailable",
        };
      }
      const row = rows.length === 1 ? rows[0] : null;
      if (!exactKeys(row, ["institutionId"]))
        return { status: "unavailable", reason: "log_row_invalid" };
      const { institutionId } = row;
      if (institutionId === null) return { status: "none" };
      if (typeof institutionId !== "string" || !UUID.test(institutionId))
        return { status: "unavailable", reason: "log_row_invalid" };
      return { status: "found", institutionId };
    },

    async readEntries(from, to) {
      if (
        !isEvidenceDomainId(evidenceDomainId) ||
        !validDate(from) ||
        !validDate(to) ||
        from.getTime() >= to.getTime()
      )
        throw new EvidenceLogSourceError("log_request_invalid");
      const rows = await rowsOf(ENTRIES_SQL, [
        evidenceDomainId,
        from.toISOString(),
        to.toISOString(),
      ]);
      const entries: { receiptId: string; acceptedAt: string; digest: string }[] = [];
      for (const row of rows) {
        const entry = entryOf(row);
        if (entry === null) throw new EvidenceLogSourceError("log_row_invalid");
        entries.push(entry);
      }
      // The job checks the order, the repeats and the day of every entry itself.
      return entries;
    },
  };
}
