// SRV-1809 (Ductus#2059 c.7208831876; evidence-segment-v4, step 3): the
// database port of the record of a transfer from an answer of the assistant
// into a work (20261220440000). One withActor transaction calls
// assistant.create_ai_transfer, which checks that the caller owns the work and
// the answer, that the text is an exact part of the answer, hashes the text,
// never keeps it, and returns the new record: its id, the SHA-256 of its
// canonical text and that text. ZD401 is unauthenticated, ZD403 (another's or
// an unknown work or answer, one answer, C-23) not_found, ZD422 invalid,
// anything else unavailable; a row of an unexpected shape is unavailable too.
// ARH-S9b: with a request key it calls assistant.create_ai_transfer_with_key
// (20261227393000); a repeat of the request answers the record of the first.
// Reading the record against its contract is the route's.
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type AiTransferCreated = {
  readonly transferId: string;
  readonly recordSha256: string;
  readonly recordText: string;
};
export type AiTransferCreateOutcome =
  | ({ readonly status: "ok" } & AiTransferCreated)
  | { readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable" };

/** R-9: a transfer the record of the work names, with the level of AI help that applied then. */
export type RecordedAiTransfer = {
  readonly aiTransferId: string;
  readonly transferredAt: string;
  /** null: not known, as for a transfer from before the level was kept. */
  readonly aiLevel: { readonly key: string; readonly nameHr: string } | null;
};
export type RecordedAiTransfersOutcome =
  | { readonly status: "ok"; readonly transfers: readonly RecordedAiTransfer[] }
  | { readonly status: "unauthenticated" | "not_found" | "unavailable" };

export type AiTransfers = {
  /** The student owner records that `text`, a part of the answer `responseId`, went into the work. */
  create(
    token: string,
    documentId: string,
    responseId: string,
    text: string,
    /** ARH-S9b: the key of one press of the button, in lower case; absent means a new request. */
    requestKey?: string,
  ): Promise<AiTransferCreateOutcome>;
  /** The transfers the record names, for the student of the work and its teacher. */
  recorded(token: string, documentId: string): Promise<RecordedAiTransfersOutcome>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;

class Malformed extends Error {}

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function failureOf(thrown: unknown): Exclude<AiTransferCreateOutcome, { status: "ok" }> {
  if (thrown instanceof Malformed) return { status: "unavailable" };
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  // ZD409 is only the request key with other content; the route declares no 409.
  if (code === "ZD409") return { status: "invalid" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

function createdOf(row: Record<string, unknown>): AiTransferCreated {
  const { transferId, recordSha256, recordText } = row;
  if (
    typeof transferId !== "string" ||
    !UUID.test(transferId) ||
    typeof recordSha256 !== "string" ||
    !SHA256.test(recordSha256) ||
    typeof recordText !== "string" ||
    recordText === ""
  ) {
    throw new Malformed();
  }
  return { transferId, recordSha256, recordText };
}

function recordedOf(row: Record<string, unknown>): RecordedAiTransfer {
  const { aiTransferId, transferredAt, levelKey, levelNameHr } = row;
  if (typeof aiTransferId !== "string" || !UUID.test(aiTransferId)) throw new Malformed();
  if (typeof transferredAt !== "string") throw new Malformed();
  if (levelKey === null && levelNameHr === null) {
    return { aiTransferId, transferredAt, aiLevel: null };
  }
  // Half a level is a broken row, never an unknown level.
  if (typeof levelKey !== "string" || typeof levelNameHr !== "string") throw new Malformed();
  return { aiTransferId, transferredAt, aiLevel: { key: levelKey, nameHr: levelNameHr } };
}

const RECORDED = `SELECT ai_transfer_id::text AS "aiTransferId",
    to_char(transferred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "transferredAt",
    level_key AS "levelKey", level_name_hr AS "levelNameHr"
  FROM app.read_work_ai_transfers($1) ORDER BY transferred_at, ai_transfer_id`;

const COLUMNS =
  'transfer_id::text AS "transferId", record_sha256 AS "recordSha256", record_text AS "recordText"';

export function createAiTransfers(withActor: WithActor): AiTransfers {
  return {
    async create(token, documentId, responseId, text, requestKey) {
      try {
        return await withActor(token, async (tx): Promise<AiTransferCreateOutcome> => {
          const rows = (
            requestKey === undefined
              ? await tx.query<Record<string, unknown>>(
                  `SELECT ${COLUMNS} FROM assistant.create_ai_transfer($1, $2::uuid, $3)`,
                  [documentId, responseId, text],
                )
              : await tx.query<Record<string, unknown>>(
                  `SELECT ${COLUMNS} FROM assistant.create_ai_transfer_with_key($1, $2::uuid, $3::uuid, $4)`,
                  [documentId, requestKey, responseId, text],
                )
          ).rows;
          if (rows.length !== 1) throw new Malformed();
          return { status: "ok", ...createdOf(rows[0]!) };
        });
      } catch (thrown) {
        return failureOf(thrown);
      }
    },
    async recorded(token, documentId) {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<RecordedAiTransfersOutcome> => {
            const { rows } = await tx.query<Record<string, unknown>>(RECORDED, [id]);
            return { status: "ok", transfers: rows.map(recordedOf) };
          },
        );
      } catch (thrown) {
        const { status } = failureOf(thrown);
        return { status: status === "invalid" ? "unavailable" : status };
      }
    },
  };
}
