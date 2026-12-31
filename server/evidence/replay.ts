// One page of the replay of a document (DAN-818, VS-1 narrow cut, step 4).
// Port of Ductus src/application/evidence/replay-reader.ts at 333e163 (DAN-344,
// route R3; DAN-537 pin), without a change of logic.
//
// The page holds the exact stored bytes of the segments from index `from` in
// chain order, each checked here: canonical, under its listed hash, linked to
// the listed segment before it and of the document asked for. The reader
// checks them again and replays them; the server runs no step (B-12 on the
// server is DAN-819). A later page is read only from the record that ends at
// the head the first page reported: one that has grown is read up to it, one
// that no longer holds it is `record_changed`. Who asks reaches this code only
// through `source`, so the owner and the teacher of the same stored state get
// the same bytes (PRODUCT §5 rule 5). Every failure is whole, never a partial
// page; `reason` is a fixed code for the server log.
//
// F4-EDI-R05-SRV (B2): the page also names, for each of its segments that was
// committed over a conflict, the earlier revision the conflict was against
// (`resolutions`). They are read after the listing, through the same viewers
// and the same submission cut, so a mark is shown only for a listed segment.
//
// REPRO-SESIJE-SRV (D-239; owner 9. 12. 2026): the first page also names the
// writing sessions of the whole record up to its head (`sessions`). A session
// is a run of consecutive segments that name the same client session (one
// opening of the work); for each, its number, the first and the last segment
// index, and the whole UTC minutes in which the server accepted its first and
// its last segment. Derived only from what the record already holds
// (evidence.segment), read through the same viewers and the same cut; nothing
// of the record is written or changed, and the segment bytes are as stored.
// No pace, pause or speed is derived from the times (D-239).
//
// SRV-VRACANJE-VERZIJE-DNEVNIK (Daniel 13. 12. 2026): the page also names, for
// each of its segments whose revision the server recorded as a restore of an
// earlier version (evidence.revision_restore, work.restore.post), that
// revision and the revision whose text it restored (`restores`). The editor
// writes a restore as one change of the whole sheet with the source
// `unattributed`, never `paste`, so neither the steps nor the process summary
// show it as typing or a paste; this mark says what it was. Read after the
// listing, through the same viewers and the same cut, like the resolutions.
// A mark is shown only on a segment whose last change has the shape of a
// restore (`restoreShaped`): the record names the lowest later revision with
// the restored text (app.revision_restore_record), which can be a revision
// typing brought back to that text; such a segment gets no mark, never a
// wrong one.
// SRV-PRIJEDLOG-DNEVNIK (owner 13. 12. 2026): the page also names, for each
// of its segments whose revision holds exactly an accepted teacher's
// suggestion (the application the student's own commit bound to it), that
// event of the writing log (`suggestions`): the suggestion, the role of its
// author in the relation to the work (never the author), its anchor and the
// revision before it, the version "before the suggestion". Read after the
// listing through the same viewers and the same cut, as the resolutions;
// the segment bytes and the chain are as stored, and nothing is inferred of
// who wrote the rest of the text.
//
// R-132, R-169 (Ductus#2111): the page also says, for each of its segments,
// the whole UTC minute in which the server accepted it and the transport
// flag computed by evidence.segment_arrival. No finer timestamp is read.
//
// OPORAVAK-SLANJA: the page also names, for each of its segments whose commit
// carried it, the client's statement that earlier steps were not received
// (`stepsNotReceived`), read as the resolutions. A page without one has no
// such key.
//
// R-169: the same way, `deviceOffsets` names the UTC offset of the device for
// each segment whose commit carried one. It only labels the device minute that
// is in the segment; the order stays that of the chain.
import type {
  ReplayDeviceOffsetReader,
  ReplayHead,
  ReplayResolutionReader,
  ReplayRestoreReader,
  ReplaySegmentSession,
  ReplaySessionReader,
  ReplaySource,
  ReplayStepsNotReceivedReader,
  ReplaySuggestionReader,
} from "../database/index.ts";
import {
  orderedReads,
  canonicalizeJcs,
  REVISION_ZERO_JCS,
  REVISION_ZERO_SHA256,
  REVISION_ZERO_V2_JCS,
  REVISION_ZERO_V2_SHA256,
  REVISION_ZERO_V3_JCS,
  REVISION_ZERO_V3_SHA256,
  sha256WebCrypto,
  verifyCanonicalEvidencePayloadV2,
} from "../domain/index.ts";
import type { InstitutionEvidencePayloadReader } from "../external/storage/index.ts";

export const REPLAY_FORMAT = "ductus-evidence-replay-v1";
/**
 * Bytes per page: the segments, plus MAX_REPLAY_CHECKPOINT_BYTES for every
 * checkpoint text the page asks for, so the texts are counted before they
 * are read. A page always holds at least one segment.
 */
export const MAX_REPLAY_PAGE_BYTES = 8 * 1024 * 1024;
/** The largest checkpoint text (evidence.document_checkpoint); a longer one is no checkpoint. */
export const MAX_REPLAY_CHECKPOINT_BYTES = 2 * 1024 * 1024;
/** Segments per page, which also bounds the checkpoint hashes one page asks for. */
export const MAX_REPLAY_PAGE_SEGMENTS = 256;
/**
 * ARH-R2: segment payloads read from storage at once for one page. Small and
 * fixed: a page reads ahead of the segment it is at, never more than this.
 */
export const REPLAY_PAYLOAD_READ_LIMIT = 4;
const DOCUMENT_ID_MAX = 256;
// C0, DEL and C1 (Ductus src/domain/collaboration isDocumentId).
// Half of a surrogate pair is no PostgreSQL text either, so no such document exists.
const CONTROL = /[\p{Cc}\p{Cs}]/u;

/**
 * Revision 0 of each document version, by its hash (SRV-33C): fixed bytes the
 * database writes from a fixed function, the same for every work of that
 * version, so a work of document v2 or v3 replays from its own revision 0
 * exactly as a v1 work does, and no checkpoint is read for it.
 */
const REVISION_ZEROS: ReadonlyMap<string, string> = new Map([
  [REVISION_ZERO_SHA256, REVISION_ZERO_JCS],
  [REVISION_ZERO_V2_SHA256, REVISION_ZERO_V2_JCS],
  [REVISION_ZERO_V3_SHA256, REVISION_ZERO_V3_JCS],
]);

/** What a page takes from one verified segment, derived once when it is read (ARH-R2). */
type ReplayRecord = {
  hash: string;
  text: string;
  byteLength: number;
  initial: string;
  final: string;
  restoreShaped: boolean;
};

export type ReplayReaderDeps = {
  /** Already bound to the requesting session; decides access and lists the record. */
  readonly source: ReplaySource;
  /** Storage of every institution; bound here to the institution the source names. */
  readonly payloads: InstitutionEvidencePayloadReader;
  /** Bound to the same session as `source`; the resolutions of the record. */
  readonly resolutions: ReplayResolutionReader;
  /** Bound to the same session as `source`; the writing session of each segment. */
  readonly sessions: ReplaySessionReader;
  /** Bound to the same session as `source`; the restores of the record. */
  readonly restores: ReplayRestoreReader;
  /** Bound to the same session as `source`; the accepted suggestions the record holds. */
  readonly suggestions: ReplaySuggestionReader;
  /** Bound to the same session as `source`; the segments with the client's statement. */
  readonly stepsNotReceived: ReplayStepsNotReceivedReader;
  /** Bound to the same session as `source`; the segments with the UTC offset of the device. */
  readonly deviceOffsets: ReplayDeviceOffsetReader;
};

/** F4-EDI-R05-SRV: the text of this device kept over the revision `conflictBaseRevision`. */
export type ReplayResolution = { kind: "keep_local"; conflictBaseRevision: number };

/**
 * SRV-VRACANJE-VERZIJE-DNEVNIK: the segment committed `revision`, which the
 * server recorded as a restore of the text of `restoredFromRevision`.
 */
export type ReplayRestore = { kind: "restore"; revision: number; restoredFromRevision: number };

/**
 * REPRO-SESIJE-SRV: one writing session of the record. `number` counts from
 * 1 in chain order; `firstIndex` and `lastIndex` are segment indices of the
 * record (as `from`); `startedAt` and `endedAt` are the whole UTC minutes in
 * which the server accepted the first and the last of its segments.
 */
export type ReplaySession = {
  number: number;
  firstIndex: number;
  lastIndex: number;
  startedAt: string;
  endedAt: string;
};

/** R-132: when the server accepted a segment, a whole UTC minute, and whether it came late. */
export type ReplayArrival = { receivedAt: string; late: boolean };

/**
 * SRV-PRIJEDLOG-DNEVNIK: the event "accepted teacher's suggestion" of one
 * segment. The segment's revision is exactly the suggestion applied to
 * `beforeRevision`, the version before it.
 */
export type ReplaySuggestion = {
  kind: "accepted_suggestion";
  suggestionId: string;
  authorRole: "teacher";
  anchor: {
    nodeId: string;
    quote: string;
    prefix: string;
    suffix: string;
    startHint: number;
    endHint: number;
  };
  beforeRevision: number;
};

export type ReplayPage = {
  replayFormat: typeof REPLAY_FORMAT;
  segmentCount: number;
  head: ReplayHead | null;
  from: number;
  next: number | null;
  /** Only on the first page: the document before the first change. */
  startDocument: string | null;
  segments: string[];
  /** Per chain break on this page: the checkpoint the replay resumes from, when one has that hash. */
  resumeDocuments: Record<string, string>;
  /** Per segment on this page that was committed over a conflict: what it resolved. */
  resolutions: Record<string, ReplayResolution>;
  /** Per segment on this page whose revision was recorded as a restore: what it restored. */
  restores: Record<string, ReplayRestore>;
  /** Only on the first page: every writing session of the record up to `head`; else empty. */
  sessions: ReplaySession[];
  /** Per segment on this page whose revision holds an accepted teacher's suggestion. */
  suggestions: Record<string, ReplaySuggestion>;
  /** Per segment on this page: when the server accepted it. */
  arrivals: Record<string, ReplayArrival>;
  /**
   * Per segment on this page whose commit carried the client's statement that
   * earlier steps were not received; absent when no segment of the page has it.
   */
  stepsNotReceived?: Record<string, { statedBy: "client" }>;
  /**
   * Per segment on this page whose commit carried the UTC offset of the device,
   * in minutes; absent when no segment of the page has it.
   */
  deviceOffsets?: Record<string, { utcOffsetMinutes: number; statedBy: "client" }>;
};

export type ReplayUnavailableReason =
  | "source_unavailable"
  | "authors_unavailable"
  | "payload_missing"
  | "payload_unavailable"
  | "invalid_segment"
  | "segment_mismatch"
  | "checkpoints_unavailable"
  | "resolutions_unavailable"
  | "restores_unavailable"
  | "sessions_unavailable"
  | "suggestions_unavailable"
  | "steps_not_received_unavailable"
  | "device_offsets_unavailable"
  | "start_missing";

export type ReplayReadResult =
  | { status: "ok"; body: string }
  | { status: "not_found" | "unauthenticated" }
  /** The record no longer ends at the head the pages are pinned to; start again from the first page. */
  | { status: "record_changed" }
  | { status: "unavailable"; reason: ReplayUnavailableReason };

export type ReplayRefusal = Exclude<ReplayReadResult, { status: "ok" }>;

export const unavailable = (reason: ReplayUnavailableReason): ReplayRefusal => ({
  status: "unavailable",
  reason,
});

/**
 * A document id that can exist: 1 to 256 code points, trimmed, no control
 * character. Stricter than or equal to the SQL check of the replay RPCs, so
 * an id refused here is one the database would answer as not found too.
 */
export function isReplayDocumentId(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() !== value) return false;
  const length = [...value].length;
  return length >= 1 && length <= DOCUMENT_ID_MAX && !CONTROL.test(value);
}

/** Whether `listing` still holds `head` at its place: the whole record up to it, by the chain of hashes. */
export function holds(listing: readonly string[], head: ReplayHead): boolean {
  const count = head.segmentCount;
  return (
    Number.isSafeInteger(count) &&
    count >= 1 &&
    count <= listing.length &&
    listing[count - 1] === head.segmentHash
  );
}

/** The source read once more; access is decided again on every read. */
export async function listing(source: ReplaySource, documentId: string) {
  let result;
  try {
    result = await source.readSource(documentId);
  } catch {
    return unavailable("source_unavailable");
  }
  if (result.status === "not_found") return { status: "not_found" } as const;
  if (result.status === "unauthenticated") return { status: "unauthenticated" } as const;
  if (result.status !== "found") return unavailable("source_unavailable");
  return result;
}

/**
 * The sessions of the listed record, in chain order: a new one starts at the
 * first segment and wherever a segment names another client session than the
 * one before it. Null when a listed segment has no row.
 */
export function sessionsOf(
  hashes: readonly string[],
  rows: readonly ReplaySegmentSession[],
): ReplaySession[] | null {
  const byHash = new Map(rows.map((row) => [row.segmentHash, row]));
  const sessions: ReplaySession[] = [];
  let previous: string | null = null;
  for (let index = 0; index < hashes.length; index++) {
    const row = byHash.get(hashes[index] as string);
    if (row === undefined) return null;
    const last = sessions.at(-1);
    if (last === undefined || row.sessionId !== previous) {
      sessions.push({
        number: sessions.length + 1,
        firstIndex: index,
        lastIndex: index,
        startedAt: row.acceptedAt,
        endedAt: row.acceptedAt,
      });
    } else {
      last.lastIndex = index;
      last.endedAt = row.acceptedAt;
    }
    previous = row.sessionId;
  }
  return sessions;
}

/**
 * SRV-VRACANJE-VERZIJE-DNEVNIK: whether the last change of a segment has the
 * shape the editor gives a restore (WEB restore-editor.ts: one change of the
 * whole sheet, source `unattributed`, ORIG-VRSTA-WEB). Typing, a paste or any
 * other source that happens to bring the text back to an earlier revision is
 * never shown as a restore. The last event, because the restore is what the
 * segment's revision ends with; text typed before it in the same segment is
 * replaced by it.
 */
export function restoreShaped(segment: { events: readonly { source: string }[] }): boolean {
  return segment.events.at(-1)?.source === "unattributed";
}

/**
 * `pin` is null for the first page and the head that page reported for every
 * later one; any other pairing is answered like an index that does not exist.
 */
export async function readReplayPage(
  deps: ReplayReaderDeps,
  documentId: string,
  from: number,
  pin: ReplayHead | null,
): Promise<ReplayReadResult> {
  const read = await readPage(deps, documentId, from, pin);
  return read.status === "page" ? { status: "ok", body: canonicalizeJcs(read.page) } : read;
}

/** A page before it is written out, with the segments of the whole pinned record it is cut from. */
export type ReplayPageRead =
  | { status: "page"; page: ReplayPage; recordedId: string; hashes: readonly string[] }
  | ReplayRefusal;

/** The page both replays share. Without a session reader `sessions` stays empty. */
export async function readPage(
  deps:
    | ReplayReaderDeps
    | (Omit<ReplayReaderDeps, "sessions" | "stepsNotReceived" | "deviceOffsets"> & {
        readonly sessions: null;
      }),
  documentId: string,
  from: number,
  pin: ReplayHead | null,
): Promise<ReplayPageRead> {
  // An id or index that cannot exist is answered like a document that does not.
  if (
    !isReplayDocumentId(documentId) ||
    !Number.isSafeInteger(from) ||
    from < 0 ||
    (from === 0) !== (pin === null)
  ) {
    return { status: "not_found" };
  }

  // Access first: a reader who may not see the document learns nothing of the pin.
  const source = await listing(deps.source, documentId);
  if (source.status !== "found") return source;
  // The page is the exact stored bytes, and they name the work by its real id. While the caller
  // knows the work only by its label the record stays closed, like a work that does not exist.
  if (source.withheld) return { status: "not_found" };
  const recordedId = source.documentId;
  if (pin !== null && !holds(source.segmentHashes, pin)) return { status: "record_changed" };
  const head = pin ?? source.head;

  const hashes = source.segmentHashes.slice(0, head?.segmentCount ?? 0);
  const page: ReplayPage = {
    replayFormat: REPLAY_FORMAT,
    segmentCount: hashes.length,
    head,
    from,
    next: null,
    startDocument: null,
    segments: [],
    resumeDocuments: {},
    resolutions: {},
    restores: {},
    sessions: [],
    suggestions: {},
    arrivals: {},
  };
  if (hashes.length === 0) {
    return from === 0 ? { status: "page", page, recordedId, hashes } : { status: "not_found" };
  }
  if (from >= hashes.length) return { status: "not_found" };

  const { institutionId, evidencePackageId } = source;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  // The segment at `index`, held to the listing: its hash, its predecessor and
  // its document. Everything the page takes from a segment is derived here,
  // once per segment (ARH-R2).
  async function read(index: number): Promise<ReplayRecord | ReplayUnavailableReason> {
    const hash = hashes[index] as string;
    let stored;
    try {
      stored = await deps.payloads.readImmutable({
        institutionId,
        evidencePackageId,
        segmentHash: hash,
      });
    } catch {
      return "payload_unavailable";
    }
    if (stored.status === "not_found") return "payload_missing";
    if (stored.status !== "found") return "payload_unavailable";
    // Own copy: the bytes checked are the bytes sent.
    const bytes = new Uint8Array(stored.bytes);
    const verified = await verifyCanonicalEvidencePayloadV2(bytes);
    if (!verified.ok) return "invalid_segment";
    if (
      verified.sha256 !== hash ||
      verified.segment.predecessorSegmentHash !== (index === 0 ? null : hashes[index - 1]) ||
      verified.segment.documentId !== recordedId
    ) {
      return "segment_mismatch";
    }
    return {
      hash,
      // Verified canonical, so the bytes are valid UTF-8 and this text encodes back to them.
      text: decoder.decode(bytes),
      byteLength: verified.byteLength,
      initial: verified.segment.initialDocumentHash,
      final: verified.segment.finalDocumentHash,
      restoreShaped: restoreShaped(verified.segment),
    };
  }

  // ARH-R2: up to REPLAY_PAYLOAD_READ_LIMIT reads run at once, ahead of the
  // segment the page is at, and never past the last segment a page can hold.
  // Each is taken in chain order, so a failure counts exactly where it would
  // when read one by one: a read past the end of the page is never awaited.
  const first = from > 0 ? from - 1 : from;
  const last = Math.min(hashes.length, from + MAX_REPLAY_PAGE_SEGMENTS);
  const take = orderedReads({
    from: first,
    to: last,
    limit: REPLAY_PAYLOAD_READ_LIMIT,
    firstAlone: false,
    read,
  });

  let previous: ReplayRecord | null = null;
  if (from > 0) {
    // Only to see whether the page starts at a break; its bytes are not sent.
    const before = await take(from - 1);
    if (typeof before === "string") return unavailable(before);
    previous = before;
  }
  const resumeHashes = new Set<string>();
  // The segments on this page whose last change is a restore's (restoreShaped).
  const restoreShapedHashes = new Set<string>();
  let pageBytes = 0;
  let index = from;
  const encoder = new TextEncoder();
  // The document the first change applies to, asked for only on the first page.
  let start: string | null = null;
  while (index < last) {
    const current = await take(index);
    if (typeof current === "string") return unavailable(current);
    const { initial } = current;
    const resumes = previous !== null && initial !== previous.final;
    // A checkpoint text this segment adds to the page; revision 0 is a fixed short text.
    const asks =
      !REVISION_ZEROS.has(initial) && (index === 0 || (resumes && !resumeHashes.has(initial)));
    const cost = current.byteLength + (asks ? MAX_REPLAY_CHECKPOINT_BYTES : 0);
    if (page.segments.length > 0 && pageBytes + cost > MAX_REPLAY_PAGE_BYTES) break;
    page.segments.push(current.text);
    if (current.restoreShaped) restoreShapedHashes.add(current.hash);
    pageBytes += cost;
    if (resumes) resumeHashes.add(initial);
    if (index === 0) start = initial;
    previous = current;
    index++;
  }
  page.next = index < hashes.length ? index : null;

  // Revision 0 is the same bytes for every work of its version; no checkpoint is read for it.
  if (start !== null) page.startDocument = REVISION_ZEROS.get(start) ?? null;
  for (const [hash, text] of REVISION_ZEROS) {
    if (resumeHashes.delete(hash)) page.resumeDocuments[hash] = text;
  }
  const wanted = new Set(resumeHashes);
  if (start !== null && page.startDocument === null) wanted.add(start);
  if (wanted.size > 0) {
    let checkpoints;
    try {
      checkpoints = await deps.source.readCheckpoints(documentId, [...wanted].sort());
    } catch {
      return unavailable("checkpoints_unavailable");
    }
    if (checkpoints.status === "unauthenticated") return { status: "unauthenticated" };
    if (checkpoints.status !== "found") return unavailable("checkpoints_unavailable");
    let missing = false;
    for (const hash of wanted) {
      const text = checkpoints.texts.get(hash);
      // Only text within the reserved size that hashes to the hash it was asked for.
      if (
        text === undefined ||
        encoder.encode(text).byteLength > MAX_REPLAY_CHECKPOINT_BYTES ||
        (await sha256WebCrypto(text)) !== hash
      ) {
        missing = true;
        continue;
      }
      if (resumeHashes.has(hash)) page.resumeDocuments[hash] = text;
      if (hash === start && page.startDocument === null) page.startDocument = text;
    }
    if (missing && head !== null) {
      // The checkpoints are read in a transaction of their own: a submission
      // recorded since the listing hides the texts past its cut. A record that
      // no longer holds the head is a changed record, never a page that looks
      // like a break without a resume.
      const again = await listing(deps.source, documentId);
      if (again.status !== "found") return again;
      if (!holds(again.segmentHashes, head)) return { status: "record_changed" };
    }
  }
  // Without the document the first change applies to there is nothing to replay.
  if (start !== null && page.startDocument === null) return unavailable("start_missing");

  // Read after the listing: a listed segment was committed with its mark in
  // the same transaction, and a submission since cuts only past the head that
  // was listed, so every listed mark is still there. Marks of segments not on
  // this page are dropped; a reader that fails fails the whole page.
  let marks;
  try {
    marks = await deps.resolutions.readResolutions(documentId);
  } catch {
    return unavailable("resolutions_unavailable");
  }
  if (marks.status === "unauthenticated") return { status: "unauthenticated" };
  if (marks.status !== "found") return unavailable("resolutions_unavailable");
  const onPage = new Set(hashes.slice(from, index));
  for (const mark of marks.marks) {
    if (onPage.has(mark.segmentHash)) {
      page.resolutions[mark.segmentHash] = {
        kind: "keep_local",
        conflictBaseRevision: mark.conflictBaseRevision,
      };
    }
  }

  // SRV-VRACANJE-VERZIJE-DNEVNIK: as the resolutions. A restore is recorded
  // after the revision it names is committed, so a mark can appear on a later
  // read of the same page; it never disappears, the table is append-only.
  let restored;
  try {
    restored = await deps.restores.readRestores(documentId);
  } catch {
    return unavailable("restores_unavailable");
  }
  if (restored.status === "unauthenticated") return { status: "unauthenticated" };
  if (restored.status !== "found") return unavailable("restores_unavailable");
  for (const mark of restored.marks) {
    if (restoreShapedHashes.has(mark.segmentHash)) {
      page.restores[mark.segmentHash] = {
        kind: "restore",
        revision: mark.revision,
        restoredFromRevision: mark.restoredFromRevision,
      };
    }
  }

  // OPORAVAK-SLANJA: stored in the transaction of the commit, so a listed
  // segment has it from its first listing. Read before the sessions: only they
  // show that a submission since cut the record, so a statement cut away with
  // its segment ends as a changed record, never as a page without it. A reader
  // that fails fails the whole page.
  if (deps.sessions !== null) {
    let stated;
    try {
      stated = await deps.stepsNotReceived.readStepsNotReceived(documentId);
    } catch {
      return unavailable("steps_not_received_unavailable");
    }
    if (stated.status === "unauthenticated") return { status: "unauthenticated" };
    if (stated.status !== "found") return unavailable("steps_not_received_unavailable");
    const notReceived = stated.marks.filter((mark) => onPage.has(mark.segmentHash));
    if (notReceived.length > 0) {
      page.stepsNotReceived = Object.fromEntries(
        notReceived.map((mark) => [mark.segmentHash, { statedBy: mark.statedBy }]),
      );
    }

    // R-169: as the statements above, and before the sessions for the same reason.
    let clocks;
    try {
      clocks = await deps.deviceOffsets.readDeviceOffsets(documentId);
    } catch {
      return unavailable("device_offsets_unavailable");
    }
    if (clocks.status === "unauthenticated") return { status: "unauthenticated" };
    if (clocks.status !== "found") return unavailable("device_offsets_unavailable");
    const offsets = clocks.marks.filter((mark) => onPage.has(mark.segmentHash));
    if (offsets.length > 0) {
      page.deviceOffsets = Object.fromEntries(
        offsets.map(({ segmentHash, utcOffsetMinutes, statedBy }) => [
          segmentHash,
          { utcOffsetMinutes, statedBy },
        ]),
      );
    }
  }

  // SRV-PRIJEDLOG-DNEVNIK: the accepted suggestions of this page's segments.
  // The commit freezes a private candidate; the database reader publishes it
  // only after that exact revision's own receipt is signed, even if the head
  // has since advanced. A pending candidate adds no event and does not change
  // the listed record or this page's success status.
  // Events of segments not on this page are dropped; a reader that fails
  // fails the whole page. Read before the sessions, as the statements above.
  let accepted;
  try {
    accepted = await deps.suggestions.readSuggestions(documentId);
  } catch {
    return unavailable("suggestions_unavailable");
  }
  if (accepted.status === "unauthenticated") return { status: "unauthenticated" };
  if (accepted.status !== "found") return unavailable("suggestions_unavailable");
  for (const event of accepted.events) {
    if (onPage.has(event.segmentHash)) {
      page.suggestions[event.segmentHash] = {
        kind: "accepted_suggestion",
        suggestionId: event.suggestionId,
        authorRole: event.authorRole,
        anchor: event.anchor,
        beforeRevision: event.beforeRevision,
      };
    }
  }
  if (deps.sessions === null) return { status: "page", page, recordedId, hashes };

  // REPRO-SESIJE-SRV: the sessions of the whole record, on the first page only,
  // and R-132: the arrival of this page's segments, from the same rows. A
  // listed segment is still there unless a submission since cut it, and a
  // record that no longer holds the head is a changed record, never a page
  // with a session or an arrival missing. Always the last read of a page: it
  // confirms the cut every read above was made in.
  let accepts;
  try {
    accepts = await deps.sessions.readSessions(documentId);
  } catch {
    return unavailable("sessions_unavailable");
  }
  if (accepts.status === "unauthenticated") return { status: "unauthenticated" };
  if (accepts.status !== "found") return unavailable("sessions_unavailable");
  const sessions = sessionsOf(hashes, accepts.segments);
  if (sessions === null) {
    const again = await listing(deps.source, documentId);
    if (again.status !== "found") return again;
    if (head !== null && !holds(again.segmentHashes, head)) return { status: "record_changed" };
    return unavailable("sessions_unavailable");
  }
  if (from === 0) page.sessions = sessions;
  for (const row of accepts.segments) {
    if (onPage.has(row.segmentHash)) {
      page.arrivals[row.segmentHash] = { receivedAt: row.acceptedAt, late: row.late };
    }
  }
  return { status: "page", page, recordedId, hashes };
}
