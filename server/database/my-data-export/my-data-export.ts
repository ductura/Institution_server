// POST-SRV-MOJI-PODACI (Daniel 12. 12. 2026., settings and sounds): the
// adapter over the download of the caller's own data (migration
// 20261225260000). The request runs with the caller's session; the link is
// used without one, since it alone carries the right, and the package is read
// by the same database call that uses it. Every part of the package is checked
// before it leaves this folder (with the student's Studio notebooks of
// 20261226200000, STUDIO-UGR-S7, and the caller's own messages about works of
// 20261227378000, ARH-SRV-1, and her notes on named versions of 20261229120000,
// ED-POB-54); an answer is the port's shape or a closed
// status, never the driver's text and never a partial package.
import type { WithActor } from "../index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Refusal = {
  status: "unauthenticated" | "conflict" | "invalid" | "gone" | "too_many" | "unavailable";
};

/** A JSON value as the database stored it (a setting's value). */
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** The caller's own data; every instant is Date.toISOString. */
export type MyDataContents = {
  profile: {
    givenName: string | null;
    familyName: string | null;
    institution: { slug: string; displayName: string | null };
    roles: string[];
    interfaceLocale: string | null;
    accountCreatedAt: string;
  };
  settings: { key: string; value: JsonValue; updatedAt: string }[];
  settingsHistory: {
    key: string;
    oldValue: JsonValue;
    newValue: JsonValue;
    byBound: boolean;
    changedByMe: boolean;
    changedAt: string;
  }[];
  notifications: {
    kind: string;
    createdAt: string;
    readAt: string | null;
    archivedAt: string | null;
  }[];
  messages: {
    conversationId: string;
    conversationKind: "direct" | "group";
    sentAt: string;
    body: string;
  }[];
  /**
   * STUDIO-UGR-S7 (contract T8, S-4): the caller's own private Studio
   * notebooks, one per work, the state as she saved it.
   */
  studioNotebooks: {
    documentId: string;
    assignmentId: string;
    revision: number;
    state: string;
  }[];
  /** The messages the caller wrote about a work, as a student or a teacher. */
  workMessages: {
    documentId: string;
    assignmentId: string;
    sentAt: string;
    body: string;
  }[];
  /** ED-POB-54 (S-4): the notes the caller wrote on named versions, never another author's. */
  versionNotes: {
    documentId: string;
    assignmentId: string;
    revision: number;
    note: string;
  }[];
};

export type MyDataExports = {
  /**
   * The caller asks for their data with the SHA-256 of the link's token the
   * server made. A second open export is conflict, a fourth request within 24
   * hours too_many.
   */
  request(
    token: string,
    tokenHash: Uint8Array,
  ): Promise<{ status: "ok"; exportId: string; expiresAt: string } | Refusal>;
  /**
   * Lets an open link through once and hands `build` the package inside the
   * same transaction: if `build` throws, or the package is not the port's
   * shape, the link stays unused.
   */
  consume<T>(
    tokenHash: Uint8Array,
    build: (contents: MyDataContents, exportId: string) => T | Promise<T>,
  ): Promise<{ status: "ok"; exportId: string; value: T } | Refusal>;
};

const REFUSALS = new Map<unknown, Refusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD409", "conflict"],
  ["ZD410", "gone"],
  ["ZD422", "invalid"],
  ["ZD429", "too_many"],
]);

/** A refusal of the database by its code; anything else, a throw of `build` too, is unavailable. */
function refusal(error: unknown): Refusal {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return { status: REFUSALS.get(code) ?? "unavailable" };
}

class BadPackage extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** An instant as the database wrote it (Date or JSON text), as Date.toISOString. */
function instant(value: unknown): string {
  const date =
    value instanceof Date ? value : typeof value === "string" ? new Date(value) : undefined;
  if (date === undefined || Number.isNaN(date.getTime())) throw new BadPackage("instant");
  return date.toISOString();
}

const optionalInstant = (value: unknown) => (value === null ? null : instant(value));

function text(value: unknown): string {
  if (typeof value !== "string") throw new BadPackage("text");
  return value;
}

const optionalText = (value: unknown) => (value === null ? null : text(value));

function list<T>(value: unknown, item: (row: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(value)) throw new BadPackage("list");
  return value.map((row) => {
    if (!isRecord(row)) throw new BadPackage("row");
    return item(row);
  });
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) throw new BadPackage("list");
  return value.map(text);
}

function json(value: unknown): JsonValue {
  if (value === undefined) throw new BadPackage("json");
  return value as JsonValue;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw new BadPackage("enum");
  return value as T;
}

/** The work a row is about, with its assignment. */
function workOf(row: Record<string, unknown>): { documentId: string; assignmentId: string } {
  const assignmentId = text(row.assignmentId);
  if (!UUID.test(assignmentId)) throw new BadPackage("assignmentId");
  const documentId = text(row.documentId);
  if (documentId.length === 0 || documentId.length > 256) throw new BadPackage("documentId");
  return { documentId, assignmentId };
}

function revisionOf({ revision }: Record<string, unknown>): number {
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
    throw new BadPackage("revision");
  }
  return revision;
}

/** The package as the database built it, checked part by part; a throw is a package of another shape. */
export function myDataContentsOf(value: unknown): MyDataContents {
  if (!isRecord(value) || !isRecord(value.profile) || !isRecord(value.profile.institution)) {
    throw new BadPackage("package");
  }
  const { profile } = value;
  const institution = value.profile.institution;
  return {
    profile: {
      givenName: optionalText(profile.givenName),
      familyName: optionalText(profile.familyName),
      institution: {
        slug: text(institution.slug),
        displayName: optionalText(institution.displayName),
      },
      roles: strings(profile.roles),
      interfaceLocale: optionalText(profile.interfaceLocale),
      accountCreatedAt: instant(profile.accountCreatedAt),
    },
    settings: list(value.settings, (row) => ({
      key: text(row.key),
      value: json(row.value),
      updatedAt: instant(row.updatedAt),
    })),
    settingsHistory: list(value.settingsHistory, (row) => {
      if (typeof row.changedByMe !== "boolean") throw new BadPackage("changedByMe");
      if (typeof row.byBound !== "boolean") throw new BadPackage("byBound");
      return {
        key: text(row.key),
        oldValue: json(row.oldValue),
        newValue: json(row.newValue),
        byBound: row.byBound,
        changedByMe: row.changedByMe,
        changedAt: instant(row.changedAt),
      };
    }),
    notifications: list(value.notifications, (row) => ({
      kind: text(row.kind),
      createdAt: instant(row.createdAt),
      readAt: optionalInstant(row.readAt),
      archivedAt: optionalInstant(row.archivedAt),
    })),
    messages: list(value.messages, (row) => {
      const conversationId = text(row.conversationId);
      if (!UUID.test(conversationId)) throw new BadPackage("conversationId");
      return {
        conversationId,
        conversationKind: oneOf(row.conversationKind, ["direct", "group"] as const),
        sentAt: instant(row.sentAt),
        body: text(row.body),
      };
    }),
    studioNotebooks: list(value.studioNotebooks, (row) => ({
      ...workOf(row),
      revision: revisionOf(row),
      state: text(row.state),
    })),
    workMessages: list(value.workMessages, (row) => ({
      ...workOf(row),
      sentAt: instant(row.sentAt),
      body: text(row.body),
    })),
    versionNotes: list(value.versionNotes, (row) => ({
      ...workOf(row),
      revision: revisionOf(row),
      note: text(row.note),
    })),
  };
}

export function createMyDataExports(withActor: WithActor): MyDataExports {
  return {
    async request(token, tokenHash) {
      if (tokenHash.byteLength !== 32) return { status: "invalid" };
      let rows: Record<string, unknown>[];
      try {
        rows = (
          await withActor(token, (tx) =>
            tx.query<Record<string, unknown>>(
              `SELECT export_id::text AS "exportId", expires_at AS "expiresAt"
                 FROM app.request_my_data_export($1::bytea)`,
              [Buffer.from(tokenHash)],
            ),
          )
        ).rows;
      } catch (error) {
        return refusal(error);
      }
      const row = rows.length === 1 ? rows[0]! : undefined;
      const exportId = row?.exportId;
      if (
        typeof exportId !== "string" ||
        !UUID.test(exportId) ||
        !(row!.expiresAt instanceof Date)
      ) {
        return { status: "unavailable" };
      }
      const expiresAt = row!.expiresAt;
      if (Number.isNaN(expiresAt.getTime())) return { status: "unavailable" };
      return { status: "ok", exportId, expiresAt: expiresAt.toISOString() };
    },

    async consume(tokenHash, build) {
      if (tokenHash.byteLength !== 32) return { status: "gone" };
      try {
        return await withActor(null, async (tx) => {
          const { rows } = await tx.query<Record<string, unknown>>(
            'SELECT export_id::text AS "exportId", contents FROM app.consume_my_data_export($1::bytea)',
            [Buffer.from(tokenHash)],
          );
          const exportId = rows.length === 1 ? rows[0]!.exportId : undefined;
          if (typeof exportId !== "string" || !UUID.test(exportId)) throw new BadPackage("row");
          const contents = myDataContentsOf(rows[0]!.contents);
          return { status: "ok" as const, exportId, value: await build(contents, exportId) };
        });
      } catch (error) {
        return refusal(error);
      }
    },
  };
}
