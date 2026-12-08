// PROC-DODATAK-SRV (Ductus#2064, Ustav v1.13 C-14, C-45): the database port of the
// add-in for Word and the extension for LibreOffice (20261221770000_addin_link.sql).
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

const LINK_COLUMNS = `link_id, state, source, code_expires_at, created_at, paired_at, revoked_at`;
type LinkDbRow = {
  link_id: string;
  state: AddinLinkStateValue;
  source: AddinSourceValue | null;
  code_expires_at: unknown;
  created_at: unknown;
  paired_at: unknown;
  revoked_at: unknown;
};
const linkOf = (row: LinkDbRow): AddinLinkRow => ({
  linkId: row.link_id,
  state: row.state,
  source: row.source,
  codeExpiresAt: instant(row.code_expires_at),
  createdAt: instant(row.created_at),
  pairedAt: instantOrNull(row.paired_at),
  revokedAt: instantOrNull(row.revoked_at),
});

type RecordDbRow = {
  record_id: string;
  link_id: string;
  kind: "snapshot" | "paste";
  trigger: "interval" | "save" | null;
  characters: number;
  source: AddinSourceValue;
  received_at: unknown;
};
const recordOf = (row: RecordDbRow): AddinRecordRow => ({
  recordId: row.record_id,
  linkId: row.link_id,
  kind: row.kind,
  trigger: row.trigger,
  characters: row.characters,
  source: row.source,
  receivedAt: instant(row.received_at),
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
            `SELECT record_id, link_id, kind, trigger, characters, source, received_at, total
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
    ): Promise<{ readonly status: "ok"; readonly link: AddinLinkRow } | AddinRefusal> {
      if (!isId(assignmentId)) return { status: "not_found" };
      return refusing(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<LinkDbRow>(
            `SELECT ${LINK_COLUMNS} FROM app.addin_link_revoke($1::uuid)`,
            [assignmentId],
          );
          const link = oneLink(rows);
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
            `SELECT record_id, link_id, kind, trigger, characters, source, received_at, body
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
            link_id: string;
            source: AddinSourceValue;
            assignment_id: string;
          }>(
            "SELECT link_id, source, assignment_id FROM app.addin_pair($1::text, $2::text, $3::text)",
            [codeHash, tokenHash, source],
          );
          const row = rows[0];
          if (rows.length !== 1 || row === undefined || row.source !== source) {
            throw new Error("unconfirmed add-in pairing");
          }
          return {
            status: "ok" as const,
            linkId: row.link_id,
            assignmentId: row.assignment_id,
            source: row.source,
          };
        }),
      );
    },

    /** The add-in sends one record over the link of the SHA-256 of its token. */
    async addRecord(
      tokenHash: string,
      record: AddinRecordToAdd,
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
          ? [tokenHash, "snapshot", record.trigger, record.text, null]
          : [tokenHash, "paste", null, null, record.characters];
      return refusing(() =>
        withActor(null, async (tx) => {
          const { rows } = await tx.query<{
            record_id: string;
            source: AddinSourceValue;
            received_at: unknown;
          }>(
            `SELECT record_id, source, received_at
               FROM app.addin_record_add($1::text, $2::text, $3::text, $4::text, $5::integer)`,
            values,
          );
          const row = rows[0];
          if (rows.length !== 1 || row === undefined) throw new Error("unconfirmed add-in record");
          return {
            status: "ok" as const,
            recordId: row.record_id,
            source: row.source,
            receivedAt: instant(row.received_at),
          };
        }),
      );
    },
  };
}

export type AddinLinkStore = ReturnType<typeof createAddinLinkStore>;
