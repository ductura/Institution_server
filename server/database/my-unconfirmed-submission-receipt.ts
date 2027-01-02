// R-203: the signed receipt (v4) of the caller's own submission whose record of
// origin was checked and not confirmed, for student.submission-unconfirmed-receipt.get.
// One withActor transaction, one STABLE statement over
// app.my_unconfirmed_submission_receipt, nothing written. The session determines
// the caller; another's, an unknown or a malformed assignment is not_found (C-23).
// The value is null while there is no such receipt. The stored text leaves only
// when it is the canonical payload of its own digest; anything else is ROW_MALFORMED.
import {
  digestSubmissionReceiptPayloadV4,
  isSignedSubmissionReceiptV4,
  type Result,
  type SignedSubmissionReceiptV4,
} from "../domain/index.ts";

import {
  MY_SUBMISSION_STATE_DATABASE_ERROR,
  MY_SUBMISSION_STATE_NOT_FOUND,
  MY_SUBMISSION_STATE_ROW_MALFORMED,
  MY_SUBMISSION_STATE_UNAUTHENTICATED,
} from "./my-submission-state.ts";
import type { WithActor } from "./with-actor.ts";

export type MyUnconfirmedSubmissionReceiptReader = {
  /** The receipt, or null when there is none; not_found for anyone else's assignment. */
  read(
    token: string | undefined,
    assignmentId: string,
  ): Promise<Result<SignedSubmissionReceiptV4 | null>>;
};

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SQL = `SELECT outcome, receipt_payload, payload_digest_sha256, signature
  FROM app.my_unconfirmed_submission_receipt($1::uuid)`;
const MALFORMED = { ok: false, error: MY_SUBMISSION_STATE_ROW_MALFORMED } as const;

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

async function resultOf(rows: unknown): Promise<Result<SignedSubmissionReceiptV4 | null>> {
  if (!Array.isArray(rows) || rows.length !== 1) return MALFORMED;
  const row: unknown = rows[0];
  if (typeof row !== "object" || row === null) return MALFORMED;
  const [outcome, text, digest, signature] = [
    "outcome",
    "receipt_payload",
    "payload_digest_sha256",
    "signature",
  ].map((key) => (Object.hasOwn(row, key) ? (row as Record<string, unknown>)[key] : undefined));
  const empty = text === null && digest === null && signature === null;
  if (outcome === "not_found") {
    return empty ? { ok: false, error: MY_SUBMISSION_STATE_NOT_FOUND } : MALFORMED;
  }
  if (outcome !== "found") return MALFORMED;
  if (empty) return { ok: true, value: null };
  if (typeof text !== "string") return MALFORMED;
  const receipt: unknown = { payload: JSON.parse(text), payloadDigestSha256: digest, signature };
  if (!isSignedSubmissionReceiptV4(receipt)) return MALFORMED;
  const { canonical, sha256 } = await digestSubmissionReceiptPayloadV4(receipt.payload);
  return canonical === text && sha256 === digest ? { ok: true, value: receipt } : MALFORMED;
}

export function createMyUnconfirmedSubmissionReceiptReader(
  withActor: WithActor,
): MyUnconfirmedSubmissionReceiptReader {
  return {
    async read(token, assignmentId) {
      if (token === undefined || !TOKEN.test(token)) {
        return { ok: false, error: MY_SUBMISSION_STATE_UNAUTHENTICATED };
      }
      if (!UUID.test(assignmentId)) return { ok: false, error: MY_SUBMISSION_STATE_NOT_FOUND };
      let rows: unknown;
      try {
        rows = await withActor(
          token,
          async (tx) => (await tx.query(SQL, [assignmentId])).rows as unknown,
        );
      } catch (thrown) {
        return {
          ok: false,
          error:
            codeOf(thrown) === "ZD401"
              ? MY_SUBMISSION_STATE_UNAUTHENTICATED
              : MY_SUBMISSION_STATE_DATABASE_ERROR,
        };
      }
      try {
        return await resultOf(rows);
      } catch {
        return MALFORMED;
      }
    },
  };
}
