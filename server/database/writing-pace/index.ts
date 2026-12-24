// SRV-TEMPO-PISANJA-RUTA (Ductus#2071): the port of
// institution.student_writing_pace() (20261222240000), the caller's writing
// pace on one assignment. One withActor transaction: the pace statement
// (STABLE, nothing written), then, for the caller's own text work or the
// document their present team shares, the bodies
// of the versions that end each day, through the owner read of the
// checkpoints (app.read_replay_checkpoints; a student's read writes no access
// log). A body never leaves this file: only its word count does
// (documentWordCount, the editor's count, a reading aid). Who asks comes only
// from the session token.
//
// The row is checked whole: a row the port cannot vouch for makes the read
// unavailable. A body that is missing (cut by a submission) or is not a
// document of an accepted version is no point of the history: the day keeps
// the day before, never a guess. No row is not_found: a teacher, another
// course, another institution and an unknown assignment are the same.
import {
  dailyWordTarget,
  documentWordCount,
  validateVersionedDocument,
  wordsHistory,
  zagrebWall,
  type WordsPoint,
} from "../../domain/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

export type WritingPacePlan =
  | {
      readonly status: "planned";
      readonly wordsPerDay: number;
      readonly remainingWords: number;
      readonly daysLeft: number;
    }
  | { readonly status: "reached" | "no_scope" | "unavailable" }
  | { readonly status: "deadline_passed"; readonly remainingWords: number };

export type WritingPace = {
  readonly scope: { readonly wordMin: number | null; readonly wordMax: number | null };
  readonly dueAt: string;
  readonly deadlineDay: string;
  readonly today: string;
  readonly wordsNow: number | null;
  readonly pace: WritingPacePlan;
  readonly history: readonly {
    readonly day: string;
    readonly words: number;
    readonly change: number;
  }[];
};

export type WritingPaceRead =
  | { readonly status: "ok"; readonly pace: WritingPace }
  | { readonly status: "unauthenticated" | "not_found" | "unavailable" };

export type WritingPaceReader = (token: string, assignmentId: string) => Promise<WritingPaceRead>;

const SQL = `SELECT w.document_kind AS "documentKind", w.word_min AS "wordMin", w.word_max AS "wordMax",
  w.due_at AS "dueAt", to_char(w.today, 'YYYY-MM-DD') AS "today",
  to_char(w.history_from, 'YYYY-MM-DD') AS "historyFrom", w.document_id AS "documentId",
  ARRAY(SELECT to_char(d, 'YYYY-MM-DD') FROM unnest(w.point_days) WITH ORDINALITY u (d, o) ORDER BY o) AS "days",
  w.point_revisions AS "revisions", w.point_hashes AS "hashes"
  FROM institution.student_writing_pace($1) w`;
const BODY_SQL = `SELECT content_hash AS "contentHash", body FROM app.read_replay_checkpoints($1, $2::text[])`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HASH = /^[0-9a-f]{64}$/u;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const KINDS: ReadonlySet<unknown> = new Set(["text", "slides", "spreadsheet"]);
/** As app.read_replay_checkpoints takes them. */
const MAX_HASHES = 512;

type Row = {
  readonly documentKind: string;
  readonly wordMin: number | null;
  readonly wordMax: number | null;
  readonly dueAt: Date;
  readonly today: string;
  readonly historyFrom: string;
  readonly documentId: string | null;
  readonly points: readonly { day: string; revision: number; hash: string }[];
};

function bound(value: unknown): value is number | null {
  return (
    value === null ||
    (Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 1_000_000)
  );
}

/** A revision as pg returns a bigint: a decimal string, or a number. */
function revisionOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,15})$/u.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

/** The row as the route reads it, or null when it is not what the function returns. */
function rowOf(row: Readonly<Record<string, unknown>>): Row | null {
  const { documentKind, wordMin, wordMax, dueAt, today, historyFrom, documentId } = row;
  const { days, revisions, hashes } = row;
  if (
    !KINDS.has(documentKind) ||
    !bound(wordMin) ||
    !bound(wordMax) ||
    !(dueAt instanceof Date) ||
    !Number.isFinite(dueAt.getTime()) ||
    typeof today !== "string" ||
    !DAY.test(today) ||
    typeof historyFrom !== "string" ||
    !DAY.test(historyFrom) ||
    !Array.isArray(days) ||
    !Array.isArray(revisions) ||
    !Array.isArray(hashes) ||
    days.length !== revisions.length ||
    days.length !== hashes.length ||
    days.length > MAX_HASHES
  ) {
    return null;
  }
  if (
    documentId === null
      ? days.length !== 0
      : typeof documentId !== "string" || documentId.length === 0 || documentId.length > 256
  ) {
    return null;
  }
  const points: { day: string; revision: number; hash: string }[] = [];
  for (let i = 0; i < days.length; i += 1) {
    const day: unknown = days[i];
    const hash: unknown = hashes[i];
    const revision = revisionOf(revisions[i]);
    if (
      typeof day !== "string" ||
      !DAY.test(day) ||
      typeof hash !== "string" ||
      !HASH.test(hash) ||
      revision === null
    ) {
      return null;
    }
    points.push({ day, revision, hash });
  }
  return {
    documentKind: documentKind as string,
    wordMin,
    wordMax,
    dueAt,
    today,
    historyFrom,
    documentId: documentId as string | null,
    points,
  };
}

/** The word count of each readable body by its content hash. */
async function wordCounts(
  tx: ActorTransaction,
  documentId: string,
  hashes: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  const counts = new Map<string, number>();
  if (hashes.length === 0) return counts;
  const { rows } = await tx.query<{ contentHash?: unknown; body?: unknown }>(BODY_SQL, [
    documentId,
    hashes,
  ]);
  for (const { contentHash, body } of rows) {
    if (typeof contentHash !== "string" || typeof body !== "string") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      continue;
    }
    const checked = validateVersionedDocument(parsed);
    if (checked.ok) counts.set(contentHash, documentWordCount(checked.doc));
  }
  return counts;
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

/** The Europe/Zagreb calendar day of an instant. */
function zagrebDay(at: Date): string {
  const wall = zagrebWall(at.getTime());
  return `${pad(wall.year, 4)}-${pad(wall.month, 2)}-${pad(wall.day, 2)}`;
}

function planOf(row: Row, wordsNow: number | null, deadlineDay: string): WritingPacePlan {
  if (wordsNow === null) return { status: "unavailable" };
  const target = row.wordMin ?? row.wordMax;
  if (target === null) return { status: "no_scope" };
  const pace = dailyWordTarget({ scopeWords: target, wordsNow, today: row.today, deadlineDay });
  return pace.status === "invalid_input" ? { status: "unavailable" } : pace;
}

/** The pace out of a checked row and the word counts of its bodies; null when the history cannot be built. */
function writingPaceOf(row: Row, counts: ReadonlyMap<string, number>): WritingPace | null {
  const deadlineDay = zagrebDay(row.dueAt);
  let wordsNow: number | null = null;
  let history: WritingPace["history"] = [];
  if (row.documentKind === "text") {
    const points: WordsPoint[] = [];
    for (const point of row.points) {
      const words = counts.get(point.hash);
      if (words !== undefined) points.push({ day: point.day, revision: point.revision, words });
    }
    const built = wordsHistory(points, row.historyFrom, row.today);
    if (built.status !== "ok") return null;
    history = built.days;
    wordsNow = history.at(-1)?.words ?? 0;
  }
  return {
    scope: { wordMin: row.wordMin, wordMax: row.wordMax },
    dueAt: row.dueAt.toISOString(),
    deadlineDay,
    today: row.today,
    wordsNow,
    pace: planOf(row, wordsNow, deadlineDay),
    history,
  };
}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

export function createWritingPaceReader(withActor: WithActor): WritingPaceReader {
  return async (token, assignmentId) => {
    if (!UUID.test(assignmentId)) return { status: "not_found" };
    try {
      return await withActor(token, async (tx): Promise<WritingPaceRead> => {
        const { rows } = await tx.query<Record<string, unknown>>(SQL, [assignmentId]);
        if (rows.length === 0) return { status: "not_found" };
        const row = rows.length === 1 ? rowOf(rows[0]!) : null;
        if (row === null) return { status: "unavailable" };
        const counts =
          row.documentKind === "text" && row.documentId !== null
            ? await wordCounts(tx, row.documentId, [
                ...new Set(row.points.map((point) => point.hash)),
              ])
            : new Map<string, number>();
        const pace = writingPaceOf(row, counts);
        return pace === null ? { status: "unavailable" } : { status: "ok", pace };
      });
    } catch (thrown) {
      return { status: codeOf(thrown) === "ZD401" ? "unauthenticated" : "unavailable" };
    }
  };
}
