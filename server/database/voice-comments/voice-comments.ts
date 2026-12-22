// GLASOVNI-KOMENTAR-SRV (Ductus#2074, N-04; D-240): the database port of a
// teacher's spoken comment on a paragraph (20261226270000). Each call is one
// withActor transaction over one RPC of schema collaboration; the RPCs decide
// who may (a teacher of the assignment records, the teachers and the student
// who owns the work hear, only the author deletes) and nothing here reads or
// writes the document. The answer is a closed status, never a database message
// or SQLSTATE: ZD401 is unauthenticated, ZD403 not_found (one answer for "not
// yours", "not there" and "no relation", C-23), ZD422 invalid, anything else
// unavailable. A row of an unexpected shape is unavailable too.
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type VoiceCommentRecord = {
  readonly id: string;
  readonly anchor: Readonly<Record<string, unknown>>;
  readonly mediaType: "audio/webm" | "audio/ogg" | "audio/mp4";
  readonly durationMs: number;
  readonly bytes: number;
  readonly sha256: string;
  readonly own: boolean;
  readonly createdWindow: string;
};

export type VoiceCommentRecording = {
  readonly anchor: Readonly<Record<string, unknown>>;
  readonly mediaType: string;
  readonly durationMs: number;
  readonly audio: Buffer;
};

export type VoiceCommentRefusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable";
};
export type VoiceCommentList = {
  readonly status: "ok";
  readonly voiceComments: readonly VoiceCommentRecord[];
};
export type VoiceCommentAudio = {
  readonly status: "ok";
  readonly mediaType: VoiceCommentRecord["mediaType"];
  readonly audio: Buffer;
  readonly sha256: string;
};

export type VoiceComments = {
  /** Records a comment and answers it as list gives it. */
  create(
    token: string,
    documentId: string,
    recording: VoiceCommentRecording,
    /** The same key answers the first recording again, without a second one. */
    requestKey?: string,
  ): Promise<
    { readonly status: "created"; readonly voiceComment: VoiceCommentRecord } | VoiceCommentRefusal
  >;
  list(token: string, documentId: string): Promise<VoiceCommentList | VoiceCommentRefusal>;
  /** The audio of one recording; a recording that is not there is not_found. */
  audio(
    token: string,
    documentId: string,
    voiceCommentId: string,
  ): Promise<VoiceCommentAudio | VoiceCommentRefusal>;
  remove(
    token: string,
    documentId: string,
    voiceCommentId: string,
  ): Promise<{ readonly status: "removed" } | VoiceCommentRefusal>;
};

const SQL = {
  create:
    "SELECT voice_comment_id AS id FROM collaboration.create_voice_comment($1, $2::jsonb, $3::bytea, $4, $5)",
  createWithKey:
    "SELECT voice_comment_id AS id FROM collaboration.create_voice_comment_with_key($1, $2::uuid, $3::jsonb, $4::bytea, $5, $6)",
  list: `SELECT voice_comment_id AS id, anchor, media_type AS "mediaType", duration_ms AS "durationMs", bytes, sha256, is_own AS own, created_window AS "createdWindow" FROM collaboration.list_voice_comments($1)`,
  audio:
    'SELECT media_type AS "mediaType", audio, sha256 FROM collaboration.voice_comment_audio($1, $2::uuid)',
  remove: "SELECT collaboration.delete_voice_comment($1::uuid) AS removed",
} as const;

/** Thrown inside the transaction for a row of an unexpected shape. */
class Malformed extends Error {}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusal(thrown: unknown): VoiceCommentRefusal {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  // Only a request key used for other content is ZD409 here; the route has no 409.
  if (code === "ZD422" || code === "ZD409") return { status: "invalid" };
  return { status: "unavailable" };
}

function isMediaType(value: unknown): value is VoiceCommentRecord["mediaType"] {
  return value === "audio/webm" || value === "audio/ogg" || value === "audio/mp4";
}

function toRecord(row: Record<string, unknown>): VoiceCommentRecord {
  const { id, anchor, mediaType, durationMs, bytes, sha256, own, createdWindow } = row;
  if (
    typeof id !== "string" ||
    typeof anchor !== "object" ||
    anchor === null ||
    !isMediaType(mediaType) ||
    typeof durationMs !== "number" ||
    typeof bytes !== "number" ||
    typeof sha256 !== "string" ||
    typeof own !== "boolean" ||
    !(createdWindow instanceof Date) ||
    Number.isNaN(createdWindow.getTime())
  ) {
    throw new Malformed();
  }
  return {
    id,
    anchor: anchor as Record<string, unknown>,
    mediaType,
    durationMs,
    bytes,
    sha256,
    own,
    createdWindow: createdWindow.toISOString(),
  };
}

export function createVoiceComments(withActor: WithActor): VoiceComments {
  async function run<T>(
    token: string,
    documentId: string,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<T | VoiceCommentRefusal> {
    try {
      return await withWork(withActor, token, documentId, (tx, work) => fn(tx, work.id));
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;

  return {
    create: (token, documentId, recording, requestKey) =>
      run(token, documentId, async (tx, workId) => {
        const content = [
          JSON.stringify(recording.anchor),
          recording.audio,
          recording.mediaType,
          recording.durationMs,
        ];
        const made =
          requestKey === undefined
            ? await rowsOf(tx, SQL.create, [workId, ...content])
            : await rowsOf(tx, SQL.createWithKey, [workId, requestKey, ...content]);
        const id = made[0]?.["id"];
        if (made.length !== 1 || typeof id !== "string") throw new Malformed();
        // Answered as the list gives it: the same row, read in the same transaction.
        const listed = (await rowsOf(tx, SQL.list, [workId])).map(toRecord);
        const voiceComment = listed.find((candidate) => candidate.id === id);
        if (voiceComment === undefined) throw new Malformed();
        return { status: "created" as const, voiceComment };
      }),
    list: (token, documentId) =>
      run(token, documentId, async (tx, workId) => ({
        status: "ok" as const,
        voiceComments: (await rowsOf(tx, SQL.list, [workId])).map(toRecord),
      })),
    audio: (token, documentId, voiceCommentId) =>
      run(token, documentId, async (tx, workId) => {
        const rows = await rowsOf(tx, SQL.audio, [workId, voiceCommentId]);
        if (rows.length === 0) return { status: "not_found" as const };
        const { mediaType, audio, sha256 } = rows[0]!;
        if (
          rows.length !== 1 ||
          !isMediaType(mediaType) ||
          !Buffer.isBuffer(audio) ||
          typeof sha256 !== "string"
        ) {
          throw new Malformed();
        }
        return { status: "ok" as const, mediaType, audio, sha256 };
      }),
    remove: (token, documentId, voiceCommentId) =>
      run(token, documentId, async (tx, workId) => {
        // The document is named so a recording is only removed through its own work.
        const named = (await rowsOf(tx, SQL.list, [workId])).map(toRecord);
        if (!named.some((candidate) => candidate.id === voiceCommentId)) {
          return { status: "not_found" as const };
        }
        const rows = await rowsOf(tx, SQL.remove, [voiceCommentId]);
        if (rows.length !== 1 || typeof rows[0]!["removed"] !== "boolean") throw new Malformed();
        return rows[0]!["removed"]
          ? { status: "removed" as const }
          : { status: "not_found" as const };
      }),
  };
}
