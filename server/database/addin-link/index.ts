// PROC-DODATAK-SRV (Ductus#2064, Ustav v1.13 C-14, C-45): the database port of the
// add-in for Word and the extension for LibreOffice (20261221790000_addin_link.sql).
// The student's calls run under the session (withActor with the cookie token); the
// add-in's calls run without one (withActor(null)) and carry only the SHA-256 of the
// pairing code or of the link token, never the code or the token. The relation to the
// work is the database's (C-23).
//
// Refusals are outcomes, never thrown: ZD401 unauthorized, ZD403 and ZD404 not_found
// (one answer), ZD409 conflict, ZD422 invalid_input, ZD429 too_many_attempts, and a
// pending code that collides with another (23505) code_taken, which the caller retries
// with a new code. Anything else is thrown.
import type { WithActor } from "../index.ts";

export type AddinSourceValue = "addin_word" | "addin_libreoffice";
export type AddinLinkStateValue = "pending" | "expired" | "paired" | "revoked";

export type AddinLinkRow = {
  readonly linkId: string;
  readonly state: AddinLinkStateValue;
  readonly source: AddinSourceValue | null;
  readonly codeExpiresAt: string;
  readonly createdAt: string;
  readonly pairedAt: string | null;
  readonly revokedAt: string | null;
};

export type AddinRecordRow = {
  readonly recordId: string;
  readonly linkId: string;
  readonly kind: "snapshot" | "paste";
  readonly trigger: "interval" | "save" | null;
  readonly characters: number;
  readonly source: AddinSourceValue;
  readonly receivedAt: string;
};

export type AddinRecordWithText = AddinRecordRow & { readonly text: string | null };

export type AddinRecordToAdd =
  | { readonly kind: "snapshot"; readonly trigger: "interval" | "save"; readonly text: string }
  | { readonly kind: "paste"; readonly characters: number };

export type AddinRefusal = {
  readonly status:
    | "unauthorized"
    | "not_found"
    | "conflict"
    | "invalid_input"
    | "too_many_attempts"
    | "code_taken";
};

const REFUSALS = new Map<unknown, AddinRefusal>([
  ["ZD401", { status: "unauthorized" }],
  ["ZD403", { status: "not_found" }],
  ["ZD404", { status: "not_found" }],
  ["ZD409", { status: "conflict" }],
  ["ZD422", { status: "invalid_input" }],
  ["ZD429", { status: "too_many_attempts" }],
  ["23505", { status: "code_taken" }],
]);

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;
const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

async function refusing<T>(run: () => Promise<T>): Promise<T | AddinRefusal> {
  try {
    return await run();
  } catch (error) {
    const refusal = REFUSALS.get(codeOf(error));
    if (refusal !== undefined) return refusal;
    throw error;
  }
}

/** A timestamp of the database as Date.toISOString; anything else throws. */
function instant(value: unknown): string {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (date === null || Number.isNaN(date.getTime())) throw new Error("invalid add-in timestamp");
  return date.toISOString();
}
const instantOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : instant(value);

const LINK_COLUMNS = `link_id AS "linkId", state, source, code_expires_at AS "codeExpiresAt",
  created_at AS "createdAt", paired_at AS "pairedAt", revoked_at AS "revokedAt"`;
type LinkDbRow = {
  linkId: string;
  state: AddinLinkStateValue;
  source: AddinSourceValue | null;
  codeExpiresAt: unknown;
  createdAt: unknown;
  pairedAt: unknown;
  revokedAt: unknown;
};
const linkOf = (row: LinkDbRow): AddinLinkRow => ({
  linkId: row.linkId,
  state: row.state,
  source: row.source,
  codeExpiresAt: instant(row.codeExpiresAt),
  createdAt: instant(row.createdAt),
  pairedAt: instantOrNull(row.pairedAt),
  revokedAt: instantOrNull(row.revokedAt),
});

type RecordDbRow = {
  recordId: string;
  linkId: string;
  kind: "snapshot" | "paste";
  trigger: "interval" | "save" | null;
  characters: number;
  source: AddinSourceValue;
  receivedAt: unknown;
};
const recordOf = (row: RecordDbRow): AddinRecordRow => ({
  recordId: row.recordId,
  linkId: row.linkId,
  kind: row.kind,
  trigger: row.trigger,
  characters: row.characters,
  source: row.source,
  receivedAt: instant(row.receivedAt),
});

function oneLink(rows: LinkDbRow[]): AddinLinkRow {
  const row = rows[0];
  if (rows.length !== 1 || row === undefined) throw new Error("unconfirmed add-in link");
  return linkOf(row);
}

export function createAddinLinkStore(withActor: WithActor) {
  return {
    /** The student starts a link of the work with a new pending code (its SHA-256). */
    async create(
      token: string,
      assignmentId: string,
      codeHash: string,
    ): Promise<{ readonly status: "ok"; readonly link: AddinLinkRow } | AddinRefusal> {
      if (!isId(assignmentId)) return { status: "not_found" };
      if (!SHA256_HEX.test(codeHash)) throw new Error("invalid code hash");
      return refusing(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<LinkDbRow>(
            `SELECT ${LINK_COLUMNS} FROM app.addin_link_create($1::uuid, $2::text)`,
            [assignmentId, codeHash],
          );
          return { status: "ok" as const, link: oneLink(rows) };
        }),
      );
    },

    /** The live link of the work and the newest records, with the count of all. */
    async read(
      token: string,
      assignmentId: string,
      limit: number,
    ): Promise<
      | {
          readonly status: "ok";
          readonly link: AddinLinkRow | null;
          readonly records: AddinRecordRow[];
          readonly recordCount: number;
        }
      | AddinRefusal
    > {
      if (!isId(assignmentId)) return { status: "not_found" };
      return refusing(() =>
        withActor(token, async (tx) => {
          const links = await tx.query<LinkDbRow>(
            `SELECT ${LINK_COLUMNS} FROM app.addin_link_current($1::uuid)`,
            [assignmentId],
          );
          if (links.rows.length > 1) throw new Error("more than one live add-in link");
          const records = await tx.query<RecordDbRow & { total: string | number }>(
            `SELECT record_id AS "recordId", link_id AS "linkId", kind, trigger, characters, source,
                    received_at AS "receivedAt", total
               FROM app.addin_records($1::uuid, $2::integer)`,
            [assignmentId, limit],
          );
          const first = records.rows[0];
          return {
            status: "ok" as const,
            link: links.rows[0] === undefined ? null : linkOf(links.rows[0]),
            records: records.rows.map(recordOf),
            recordCount: first === undefined ? 0 : Number(first.total),
          };
        }),
      );
    },

    /** The student disconnects the live link; answers it as revoked. */
    async revoke(
      token: string,
      assignmentId: string,
      expectedLinkId?: string,
    ): Promise<{ readonly status: "ok"; readonly link: AddinLinkRow } | AddinRefusal> {
      if (!isId(assignmentId)) return { status: "not_found" };
      return refusing(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<LinkDbRow>(
            `SELECT ${LINK_COLUMNS} FROM app.addin_link_revoke($1::uuid)`,
            [assignmentId],
          );
          const link = oneLink(rows);
          // Check the row actually changed, inside the transaction. Throwing
          // makes withActor roll back before refusing maps the error to 404.
          if (expectedLinkId !== undefined && link.linkId !== expectedLinkId) {
            throw Object.assign(new Error("add-in link changed"), { code: "ZD404" });
          }
          if (link.state !== "revoked") throw new Error("unconfirmed add-in revocation");
          return { status: "ok" as const, link };
        }),
      );
    },

    /** One record of the work, with the text of a snapshot. */
    async readRecord(
      token: string,
      assignmentId: string,
      recordId: string,
    ): Promise<{ readonly status: "ok"; readonly record: AddinRecordWithText } | AddinRefusal> {
      if (!isId(assignmentId) || !isId(recordId)) return { status: "not_found" };
      return refusing(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<RecordDbRow & { body: string | null }>(
            `SELECT record_id AS "recordId", link_id AS "linkId", kind, trigger, characters, source,
                    received_at AS "receivedAt", body
               FROM app.addin_record_read($1::uuid, $2::uuid)`,
            [assignmentId, recordId],
          );
          const row = rows[0];
          if (rows.length !== 1 || row === undefined) throw new Error("invalid add-in record");
          return { status: "ok" as const, record: { ...recordOf(row), text: row.body } };
        }),
      );
    },

    /** The add-in pairs with the SHA-256 of a code; the link takes the SHA-256 of the token. */
    async pair(
      codeHash: string,
      tokenHash: string,
      source: AddinSourceValue,
    ): Promise<
      | {
          readonly status: "ok";
          readonly linkId: string;
          readonly assignmentId: string;
          readonly source: AddinSourceValue;
        }
      | AddinRefusal
    > {
      if (!SHA256_HEX.test(codeHash) || !SHA256_HEX.test(tokenHash)) {
        throw new Error("invalid add-in hash");
      }
      return refusing(() =>
        withActor(null, async (tx) => {
          const { rows } = await tx.query<{
            linkId: string;
            source: AddinSourceValue;
            assignmentId: string;
          }>(
            `SELECT link_id AS "linkId", source, assignment_id AS "assignmentId"
               FROM app.addin_pair($1::text, $2::text, $3::text)`,
            [codeHash, tokenHash, source],
          );
          const row = rows[0];
          if (rows.length !== 1 || row === undefined || row.source !== source) {
            throw new Error("unconfirmed add-in pairing");
          }
          return {
            status: "ok" as const,
            linkId: row.linkId,
            assignmentId: row.assignmentId,
            source: row.source,
          };
        }),
      );
    },

    /** The add-in sends one record over the link of the SHA-256 of its token. */
    async addRecord(
      tokenHash: string,
      record: AddinRecordToAdd,
      /** ARH-S9b: the key of one sending, in lower case; absent means a new record. */
      requestKey?: string,
    ): Promise<
      | {
          readonly status: "ok";
          readonly recordId: string;
          readonly source: AddinSourceValue;
          readonly receivedAt: string;
        }
      | AddinRefusal
    > {
      if (!SHA256_HEX.test(tokenHash)) return { status: "unauthorized" };
      const values =
        record.kind === "snapshot"
          ? ["snapshot", record.trigger, record.text, null]
          : ["paste", null, null, record.characters];
      const result = await refusing(() =>
        withActor(null, async (tx) => {
          const { rows } = await tx.query<{
            recordId: string;
            source: AddinSourceValue;
            receivedAt: unknown;
          }>(
            `SELECT record_id AS "recordId", source, received_at AS "receivedAt"
               FROM ${
                 requestKey === undefined
                   ? "app.addin_record_add($1::text, $2::text, $3::text, $4::text, $5::integer)"
                   : "app.addin_record_add_with_key($1::text, $2::uuid, $3::text, $4::text, $5::text, $6::integer)"
               }`,
            requestKey === undefined ? [tokenHash, ...values] : [tokenHash, requestKey, ...values],
          );
          const row = rows[0];
          if (rows.length !== 1 || row === undefined) throw new Error("unconfirmed add-in record");
          return {
            status: "ok" as const,
            recordId: row.recordId,
            source: row.source,
            receivedAt: instant(row.receivedAt),
          };
        }),
      );
      // ZD409 is only the request key with other content; the route declares no 409.
      return result.status === "conflict" ? { status: "invalid_input" } : result;
    },
  };
}

export type AddinLinkStore = ReturnType<typeof createAddinLinkStore>;
