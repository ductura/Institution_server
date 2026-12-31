/**
 * IP-13: the replay of a record with the person who sent each segment. The
 * segments, documents and marks are those of the replay without authors, read
 * by the same code; only the people and the sessions are added here.
 *
 * It says who sent a change, never how much anyone wrote: no count, share,
 * duration or rank of a person is computed, and people stand in alphabetical
 * order.
 */
import type {
  ReplayAuthorName,
  ReplayAuthorReader,
  ReplayHead,
  ReplaySegmentAuthor,
} from "../database/index.ts";
import { canonicalizeJcs, sha256WebCrypto } from "../domain/index.ts";
import {
  holds,
  listing,
  readPage,
  type ReplayPage,
  type ReplayReaderDeps,
  type ReplayReadResult,
  type ReplaySession,
  unavailable,
} from "./replay.ts";

const REPLAY_AUTHORS_FORMAT = "ductura.replay-authors.v1";
const PERSON_DOMAIN = "ductura.replay.person.v1";
const PERSON_LABEL_LENGTH = 16;

/**
 * One person of this record. `person` is a label of this work only, also telling
 * apart namesakes and people whose account has no name.
 */
export type ReplayPerson = ReplayAuthorName & { person: string };

/**
 * One client session of one person. Sessions of people writing at the same
 * time overlap, so a segment between the two indices may be of another one;
 * `authors` names the session of each segment.
 */
export type ReplayPersonSession = ReplaySession & { person: string };

export type ReplayAuthorsPage = Omit<
  ReplayPage,
  "replayFormat" | "sessions" | "arrivals" | "stepsNotReceived" | "deviceOffsets"
> & {
  replayFormat: typeof REPLAY_AUTHORS_FORMAT;
  notice: "not_authorship_evidence";
  /** On every page: everyone who sent a segment of the record up to `head`. */
  persons: ReplayPerson[];
  /** Per segment on this page, in their order: who sent it and in which session. */
  authors: { person: string; session: number }[];
  /** Only on the first page: every session of the record up to `head`; else empty. */
  sessions: ReplayPersonSession[];
};

type Attribution = Pick<ReplayAuthorsPage, "persons" | "authors" | "sessions">;

/** A label that says nothing of the person outside this work, nor of their place among the others. */
async function personLabel(recordedId: string, authorId: string): Promise<string> {
  const digest = await sha256WebCrypto(canonicalizeJcs([PERSON_DOMAIN, recordedId, authorId]));
  return digest.slice(0, PERSON_LABEL_LENGTH);
}

/** Alphabetical, people without a name last; the label settles a tie. */
function byName(a: ReplayPerson, b: ReplayPerson): number {
  const byLabel = a.person < b.person ? -1 : 1;
  if (a.familyName === null) return b.familyName === null ? byLabel : 1;
  if (b.familyName === null) return -1;
  return (
    a.familyName.localeCompare(b.familyName, "hr") ||
    a.givenName.localeCompare(b.givenName, "hr") ||
    byLabel
  );
}

/**
 * The people and sessions of the whole listed record, `authors` for every
 * segment of it. Null when a listed segment has no author, or when two people
 * would share a label.
 */
export async function attributeRecord(
  recordedId: string,
  hashes: readonly string[],
  rows: readonly ReplaySegmentAuthor[],
): Promise<Attribution | null> {
  const byHash = new Map(rows.map((row) => [row.segmentHash, row]));
  const people = new Map<string, ReplayPerson>();
  const labels = new Set<string>();
  const authors: Attribution["authors"] = [];
  const sessions: ReplayPersonSession[] = [];
  const sessionOf = new Map<string, ReplayPersonSession>();
  for (const [index, hash] of hashes.entries()) {
    const row = byHash.get(hash);
    if (row === undefined) return null;
    let person = people.get(row.authorId);
    if (person === undefined) {
      const label = await personLabel(recordedId, row.authorId);
      if (labels.has(label)) return null;
      labels.add(label);
      person =
        row.familyName === null
          ? { person: label, givenName: null, familyName: null }
          : { person: label, givenName: row.givenName, familyName: row.familyName };
      people.set(row.authorId, person);
    }
    // The client names its session, so the same name from two people is two sessions.
    const key = `${row.authorId} ${row.sessionId}`;
    let session = sessionOf.get(key);
    if (session === undefined) {
      session = {
        number: sessions.length + 1,
        person: person.person,
        firstIndex: index,
        lastIndex: index,
        startedAt: row.acceptedAt,
        endedAt: row.acceptedAt,
      };
      sessionOf.set(key, session);
      sessions.push(session);
    }
    session.lastIndex = index;
    session.endedAt = row.acceptedAt;
    authors.push({ person: person.person, session: session.number });
  }
  return { persons: [...people.values()].sort(byName), authors, sessions };
}

export type ReplayAuthorsReaderDeps = Omit<
  ReplayReaderDeps,
  "sessions" | "stepsNotReceived" | "deviceOffsets"
> & {
  readonly authors: ReplayAuthorReader;
};

/** As readReplayPage, with authors. A page whose authors are not whole is no page. */
export async function readReplayAuthorsPage(
  deps: ReplayAuthorsReaderDeps,
  documentId: string,
  from: number,
  pin: ReplayHead | null,
): Promise<ReplayReadResult> {
  const read = await readPage({ ...deps, sessions: null }, documentId, from, pin);
  if (read.status !== "page") return read;
  const { page, recordedId, hashes } = read;

  let attribution: Attribution | null = { persons: [], authors: [], sessions: [] };
  if (page.head !== null) {
    let found;
    try {
      found = await deps.authors.readAuthors(documentId);
    } catch {
      return unavailable("authors_unavailable");
    }
    if (found.status === "not_found") return { status: "not_found" };
    if (found.status === "unauthenticated") return { status: "unauthenticated" };
    if (found.status !== "found") return unavailable("authors_unavailable");
    attribution = await attributeRecord(recordedId, hashes, found.segments);
    if (attribution === null) {
      // Access or the record may have changed between the two reads; decide on both again.
      const again = await listing(deps.source, documentId);
      if (again.status !== "found") return again;
      if (again.withheld) return { status: "not_found" };
      if (!holds(again.segmentHashes, page.head)) return { status: "record_changed" };
      return unavailable("authors_unavailable");
    }
  }

  const body: ReplayAuthorsPage = {
    // The closed IP-13 response contains the original marks and its own sessions.
    segmentCount: page.segmentCount,
    head: page.head,
    from: page.from,
    next: page.next,
    startDocument: page.startDocument,
    segments: page.segments,
    resumeDocuments: page.resumeDocuments,
    resolutions: page.resolutions,
    restores: page.restores,
    suggestions: page.suggestions,

    replayFormat: REPLAY_AUTHORS_FORMAT,
    notice: "not_authorship_evidence",
    persons: attribution.persons,
    authors: attribution.authors.slice(from, from + page.segments.length),
    sessions: from === 0 ? attribution.sessions : [],
  };
  return { status: "ok", body: canonicalizeJcs(body) };
}
