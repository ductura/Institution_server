/**
 * IP-13: who sent each segment of one record, for the replay with authors.
 * The author is the person whose session delivered the segment, as the server
 * recorded it; what a device names inside a segment is never the author.
 */
import {
  isUnauthenticated,
  type ReplaySegmentSession,
  readSegmentSession,
} from "./replay-source.ts";
import type { WithActor } from "./with-actor.ts";
import { withWork } from "./work-ref/index.ts";

type Row = Record<string, unknown>;

/** Both null when the account has no name pair, never a stand-in. */
export type ReplayAuthorName =
  { givenName: string; familyName: string } | { givenName: null; familyName: null };

/** One segment with its session, its minute, and the person who sent it. */
export type ReplaySegmentAuthor = Omit<ReplaySegmentSession, "late"> &
  ReplayAuthorName & {
    /** The account of the author. It never leaves the server; a page carries a label instead. */
    authorId: string;
  };

export type ReplayAuthorsResult =
  | { status: "found"; segments: readonly ReplaySegmentAuthor[] }
  | { status: "unauthenticated" }
  | { status: "not_found" }
  | { status: "unavailable"; reason: string };

/**
 * The authors of one record, bound to one session: the same viewers and the
 * same submission cut as the source. A viewer who may not see names has none.
 */
export type ReplayAuthorReader = {
  readAuthors(documentId: string): Promise<ReplayAuthorsResult>;
};

const AUTHORS_SQL =
  "SELECT segment_hash, session_id, accepted_at, author_id, given_name, family_name" +
  " FROM app.read_replay_authors($1)";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isName = (value: unknown): value is string => typeof value === "string" && value !== "";

function authorName(givenName: unknown, familyName: unknown): ReplayAuthorName | null {
  if (givenName === null && familyName === null) return { givenName, familyName };
  return isName(givenName) && isName(familyName) ? { givenName, familyName } : null;
}

/**
 * The rows of app.read_replay_authors. A segment without an author, or with half
 * a name, refuses the whole list; an account without a name keeps its segments.
 */
export function authorsResult(rows: readonly Row[]): ReplayAuthorsResult {
  const malformed = { status: "unavailable", reason: "authors_malformed" } as const;
  const seen = new Set<string>();
  const segments: ReplaySegmentAuthor[] = [];
  for (const row of rows) {
    const segment = readSegmentSession(row, seen);
    if (segment === null) return malformed;
    const authorId = row.author_id;
    const name = authorName(row.given_name, row.family_name);
    if (typeof authorId !== "string" || !UUID.test(authorId)) return malformed;
    if (name === null) return malformed;
    segments.push({ ...segment, ...name, authorId });
  }
  return { status: "found", segments };
}

/** The author reader of one session's token; the token is only presented, never a parameter. */
export function createReplayAuthorReader(withActor: WithActor, token: string): ReplayAuthorReader {
  return {
    async readAuthors(documentId) {
      let rows: Row[];
      try {
        rows = (
          await withWork(withActor, token, documentId, (tx, { id }) =>
            tx.query<Row>(AUTHORS_SQL, [id]),
          )
        ).rows;
      } catch (error) {
        if (isUnauthenticated(error)) return { status: "unauthenticated" };
        if (error && typeof error === "object" && "code" in error && error.code === "ZD404")
          return { status: "not_found" };
        throw error;
      }
      return authorsResult(rows);
    },
  };
}
