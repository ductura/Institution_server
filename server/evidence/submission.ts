import { decideSubmission, type SubmissionBlockReason } from "./submission-decision.ts";
import type { InstitutionEvidencePayloadReader } from "../application/ports/evidence-reconstruction.ts";
import type { SigningKeyProvider } from "../external/keys/signing-key-provider.ts";
import { isSubmissionInstant } from "../domain/forensics/submission-receipt.ts";
import type { SignedSubmissionReceiptV2 } from "../domain/forensics/submission-receipt-v2.ts";
import { LEKTA_RELEASE, RECORDED_PRINT_VERSION } from "../domain/index.ts";
import type { WithActor } from "../database/with-actor.ts";

import { issueSubmissionReceiptV2 } from "./submission-receipt.ts";
import { reconstructSubmissionRecord } from "./submission-record.ts";
import type { SubmissionTimeStamping } from "./submission-timestamp.ts";

/**
 * B-12 step 4b2 (docs/BACKEND.md 4.6; contract on #385): a student's
 * submission. The request is written first, with the database clock at the
 * click, in its own transaction. The receipt v2 is signed and bound once and
 * then returned unchanged (DAN-291).
 *
 * R-203: the state of the record of origin never refuses a submission. The
 * submission is recorded right after the click, before the record is read,
 * from the text the database keeps for exactly this work, author and revision
 * (app.record_requested_submission compares its hash with the one the click
 * pinned); no text comes from a segment. Only then is the record reconstructed,
 * and the receipt is signed only for a record that gives the recorded text:
 * anything else leaves the submission recorded with its receipt waiting, and
 * the worker keeps what it finds out about the record (submission-verdict.ts).
 * Only when the database has no such text does the record decide, as before:
 * a `submit` decision lets `record_submission` run with the reconstructed hash.
 *
 * PIL-K-IZJAVA-SRV: while the assignment requires a declaration, the database
 * refuses a request without one confirmed for the submitted revision, and the
 * record of a request that carries none, with ZD428 (20261214110000); nothing
 * is written. That refusal is `declaration_required`, never `unavailable`: the
 * student fixes it by confirming the declaration, a retry alone never does.
 *
 * EVID-ZIG-PREDAJE: once the receipt is signed and bound, the digest of its
 * payload is handed to the time stamping in the background. Its outcome never
 * changes the answer: a missing stamp is a gap record, not a failed submission.
 *
 * ED-OGL-6-SRV: an input with `message` (a normalized message or null, see
 * submission-message.ts) is the click that takes the student's message to the
 * mentor, app.request_submission(text, bigint, text) (20261225470000): the
 * message is recorded with the request the click writes, and the submitted
 * outcome carries the message stored with that request (the first click
 * binds; null when it has none). An input without `message` is the click of
 * the earlier majors, unchanged. The message is never in the receipt and
 * never in a log or an error code.
 *
 * LEKTA-PRAVILA-PRI-PREDAJI (20261227520000): the click names the Lekta release
 * the server serves, for its transaction alone, and the database records it on
 * the request with the profile the work follows; the formatting rules of a
 * submitted work are read from that record.
 */

export type SubmissionStage =
  "request" | "record" | "chain" | "storage" | "verification" | "submission" | "signing";

export type SubmissionOutcome =
  | {
      status: "submitted";
      receipt: SignedSubmissionReceiptV2;
      /** ED-OGL-6-SRV: present only for an input with `message`; the stored one. */
      message?: string | null;
    }
  | { status: "blocked"; reason: SubmissionBlockReason }
  | { status: "stale_revision"; currentRevision: number }
  | { status: "already_requested"; revision: number }
  | { status: "not_acknowledged" | "not_open" | "not_found" | "unauthenticated" | "invalid" }
  | { status: "declaration_required" }
  | { status: "unavailable"; stage: SubmissionStage; code: string };

export type SubmissionDependencies = {
  withActor: WithActor;
  payloads: InstitutionEvidencePayloadReader;
  signer: SigningKeyProvider;
  /** EVID-ZIG-PREDAJE: the RFC 3161 stamping of the receipt; absent stamps nothing. */
  timeStamping?: Pick<SubmissionTimeStamping, "schedule"> | undefined;
  /** R-189: the build that takes the submission, recorded with the click; absent records none. */
  build?: SubmissionBuild | undefined;
};

export type SubmissionBuild = {
  readonly apiVersion: string;
  readonly commit: string | null;
  readonly componentsSha256: string | null;
};

// Times as the database writes them, with microseconds, in UTC (#460 limit 6).
const US = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const REQUEST_SQL = `SELECT outcome, submission_request_id, revision
  FROM app.request_submission($1, $2)`;
// ED-OGL-6-SRV: the same click with the message, answering the stored message.
const REQUEST_MESSAGE_SQL = `SELECT outcome, submission_request_id, revision, message
  FROM app.request_submission($1, $2, $3)`;
const LEKTA_RELEASE_SQL = "SELECT pg_catalog.set_config('app.lekta_release', $1, true)";
const PRINT_VERSION_SQL = "SELECT pg_catalog.set_config('app.print_version', $1, true)";
const BUILD_SQL = `SELECT pg_catalog.set_config('app.build_api_version', $1, true),
  pg_catalog.set_config('app.build_commit', $2, true),
  pg_catalog.set_config('app.build_components', $3, true)`;
const ACTOR_SQL = "SELECT app.current_user_id() AS user_id";
const RECORD_SAVED_SQL =
  "SELECT outcome, submission_id FROM app.record_requested_submission($1::uuid)";
const RECORD_SQL = "SELECT outcome, submission_id FROM app.record_submission($1::uuid, $2)";
const STORED_SQL = `SELECT id::text, assignment_id::text, assignment_version, revision::text, artifact_hash,
       ${US("requested_at")} AS requested_at, ${US("due_at")} AS due_at, after_deadline
  FROM app.recorded_submission_for_receipt($1::uuid, $2::uuid)`;

const unavailable = (stage: SubmissionStage, code: string): SubmissionOutcome => ({
  status: "unavailable",
  stage,
  code,
});

/** ZD428: the assignment requires a declaration the request does not carry. */
const declarationRequired = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === "ZD428";

type RequestRow = {
  outcome: unknown;
  submission_request_id: unknown;
  revision: unknown;
  message?: unknown;
};

/** The input of a submission; `message` only on the click that takes it (ED-OGL-6-SRV). */
export type SubmissionInput = {
  readonly documentId: string;
  readonly revision: number;
  readonly message?: string | null;
};

/** The click: a session, then `request_submission`. Committed before any reconstruction. */
async function request(deps: SubmissionDependencies, token: string, input: SubmissionInput) {
  const { documentId, revision } = input;
  const withMessage = input.message !== undefined;
  return deps.withActor(
    token,
    async (
      tx,
    ): Promise<
      SubmissionOutcome | { status: "requested"; id: string; message?: string | null }
    > => {
      // A missing or ended session is told apart from a refusal (401, not 404).
      const actor = await tx.query<{ user_id: unknown }>(ACTOR_SQL);
      if (typeof actor.rows[0]?.user_id !== "string") return { status: "unauthenticated" };
      await tx.query(LEKTA_RELEASE_SQL, [LEKTA_RELEASE]);
      await tx.query(PRINT_VERSION_SQL, [String(RECORDED_PRINT_VERSION)]);
      const { build } = deps;
      if (build !== undefined) {
        // An empty name is recorded as none.
        const named = [build.apiVersion, build.commit ?? "", build.componentsSha256 ?? ""];
        await tx.query(BUILD_SQL, named);
      }
      const { rows } = withMessage
        ? await tx.query<RequestRow>(REQUEST_MESSAGE_SQL, [documentId, revision, input.message])
        : await tx.query<RequestRow>(REQUEST_SQL, [documentId, revision]);
      const row = rows.length === 1 ? rows[0] : undefined;
      switch (row?.outcome) {
        case "requested":
        case "existing": {
          if (typeof row.submission_request_id !== "string")
            return unavailable("request", "request_malformed");
          // The message stored with the request: a text, or null for none.
          const stored = typeof row.message === "string" ? row.message : null;
          if (withMessage && stored === null && row.message !== null)
            return unavailable("request", "request_malformed");
          // The first click binds (P5, P8); a click naming another revision is told
          // which one was requested, never answered about it (owner, #87 6264259216).
          if (row.outcome === "existing") {
            const requested = Number(row.revision);
            if (row.revision === null || !Number.isSafeInteger(requested) || requested < 1) {
              return unavailable("request", "request_malformed");
            }
            if (requested !== revision) return { status: "already_requested", revision: requested };
          }
          return withMessage
            ? {
                status: "requested",
                id: row.submission_request_id,
                message: stored,
              }
            : { status: "requested", id: row.submission_request_id };
        }
        case "unauthorized":
          return { status: "not_found" };
        case "invalid":
        case "not_acknowledged":
        case "not_open":
          return { status: row.outcome };
        case "no_evidence":
          return { status: "blocked", reason: "no_evidence" };
        case "stale_revision": {
          const current = Number(row.revision);
          return Number.isSafeInteger(current) && current >= 0
            ? { status: "stale_revision", currentRevision: current }
            : unavailable("request", "request_malformed");
        }
        default:
          return unavailable("request", "request_outcome_unknown");
      }
    },
  );
}

type StoredRow = Record<
  | "id"
  | "assignment_id"
  | "assignment_version"
  | "revision"
  | "artifact_hash"
  | "requested_at"
  | "due_at"
  | "after_deadline",
  unknown
>;

/** Whether the session ended since the click (logout in another tab); a fault is not an ended session. */
async function sessionEnded(deps: SubmissionDependencies, token: string): Promise<boolean> {
  try {
    return await deps.withActor(token, async (tx) => {
      const actor = await tx.query<{ user_id: unknown }>(ACTOR_SQL);
      return typeof actor.rows[0]?.user_id !== "string";
    });
  } catch {
    return false;
  }
}

/**
 * Records the submission of a request in one transaction and reads it back.
 * `reconstructed` null records the text the database keeps; a hash is the one
 * the record gave, for a request whose saved text is not there.
 */
async function record(
  deps: SubmissionDependencies,
  token: string,
  requestId: string,
  reconstructed: string | null,
): Promise<StoredRow | SubmissionOutcome | { status: "text_unavailable" }> {
  try {
    return await deps.withActor(token, async (tx) => {
      // The session can end between two steps (logout in another tab): 401, as in step 1.
      const actor = await tx.query<{ user_id: unknown }>(ACTOR_SQL);
      if (typeof actor.rows[0]?.user_id !== "string") return { status: "unauthenticated" } as const;
      const recorded = await (reconstructed === null
        ? tx.query<{ outcome: unknown; submission_id: unknown }>(RECORD_SAVED_SQL, [requestId])
        : tx.query<{ outcome: unknown; submission_id: unknown }>(RECORD_SQL, [
            requestId,
            reconstructed,
          ]));
      const outcome = recorded.rows.length === 1 ? recorded.rows[0]!.outcome : undefined;
      if (outcome === "unauthorized") return { status: "not_found" } as const;
      if (outcome === "text_unavailable") return { status: "text_unavailable" } as const;
      // The stored revision's hash is not the reconstructed one: never a success.
      if (outcome === "artifact_mismatch")
        return { status: "blocked", reason: "record_mismatch" } as const;
      if (outcome !== "recorded" && outcome !== "existing")
        return unavailable("submission", "submission_outcome_unknown");
      const { rows } = await tx.query<StoredRow>(STORED_SQL, [
        requestId,
        recorded.rows[0]!.submission_id,
      ]);
      return rows.length === 1 ? rows[0]! : unavailable("submission", "submission_malformed");
    });
  } catch (error) {
    if (declarationRequired(error)) return { status: "declaration_required" };
    return unavailable("submission", "submission_failed");
  }
}

export async function submitWork(
  deps: SubmissionDependencies,
  token: string,
  input: SubmissionInput,
): Promise<SubmissionOutcome> {
  let requested: Awaited<ReturnType<typeof request>>;
  try {
    requested = await request(deps, token, input);
  } catch (error) {
    if (declarationRequired(error)) return { status: "declaration_required" };
    return unavailable("request", "request_failed");
  }
  if (requested.status !== "requested") return requested;

  const saved = await record(deps, token, requested.id, null);
  if ("status" in saved && saved.status !== "text_unavailable") return saved;

  const read = await reconstructSubmissionRecord(deps, token, requested.id);
  if (read.status === "unauthenticated" || read.status === "not_found")
    return { status: read.status };
  const decision = read.status === "reconstructed" ? decideSubmission(read.outcome) : null;
  let stored: StoredRow;
  if ("status" in saved) {
    // No saved text to record: the record is all there is, and it decides.
    if (read.status === "unavailable") return unavailable("record", read.code);
    if (decision?.decision === "blocked") return { status: "blocked", reason: decision.reason };
    if (decision?.decision !== "submit")
      return unavailable(decision?.stage ?? "record", "reconstruction_unavailable");
    const proven = await record(deps, token, requested.id, decision.artifactSha256);
    if ("status" in proven)
      return proven.status === "text_unavailable"
        ? unavailable("submission", "submission_outcome_unknown")
        : proven;
    stored = proven;
  } else {
    // Recorded. The receipt waits while the record is not confirmed.
    stored = saved;
  }
  if (read.status === "unavailable") return unavailable("signing", read.code);
  if (read.status !== "reconstructed") return { status: read.status };
  if (decision?.decision !== "submit")
    return unavailable(
      "signing",
      decision?.decision === "blocked" ? decision.reason : "reconstruction_unavailable",
    );

  const { record: proof } = read;
  if (
    typeof stored.id !== "string" ||
    typeof stored.assignment_id !== "string" ||
    typeof stored.assignment_version !== "number" ||
    stored.revision !== String(proof.revision) ||
    stored.artifact_hash !== decision.artifactSha256 ||
    !isSubmissionInstant(stored.requested_at) ||
    !isSubmissionInstant(stored.due_at) ||
    typeof stored.after_deadline !== "boolean"
  ) {
    return unavailable("submission", "submission_malformed");
  }
  const issued = await issueSubmissionReceiptV2(deps, token, {
    submissionId: stored.id,
    evidenceDomainId: proof.evidenceDomainId,
    principalId: proof.principalId,
    assignmentId: stored.assignment_id,
    assignmentVersion: stored.assignment_version,
    documentId: proof.documentId,
    evidencePackageId: proof.evidencePackageId,
    revision: proof.revision,
    artifactSha256: decision.artifactSha256,
    evidenceHeadSegmentHash: decision.evidenceHeadSegmentHash,
    requestedAt: stored.requested_at,
    dueAt: stored.due_at,
    afterDeadline: stored.after_deadline,
  });
  if (issued.status !== "signed")
    return (await sessionEnded(deps, token))
      ? { status: "unauthenticated" }
      : unavailable("signing", issued.code);
  try {
    deps.timeStamping?.schedule({
      institutionId: proof.institutionId,
      submissionId: stored.id,
      receiptSha256: issued.receipt.payloadDigestSha256,
    });
  } catch {
    // The stamp is evidence next to the receipt; the submission stands without it.
  }
  return requested.message === undefined
    ? { status: "submitted", receipt: issued.receipt }
    : { status: "submitted", receipt: issued.receipt, message: requested.message };
}
