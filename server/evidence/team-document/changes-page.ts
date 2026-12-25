// IP-6 (docs/contracts/work-team-v1.md, "Dohvat promjena"): one page of the
// changes of a team's shared document after a revision, for a present member.
// The page holds the exact stored bytes of each segment, as text, with the
// member whose session sent it. Every segment is verified against the hash and
// the predecessor the database names before the page is answered: a missing, a
// changed or a foreign segment is no page at all, never a shorter one.
// The notice is always there: who sent a change is its source, never a claim
// of authorship.
import { verifyCanonicalEvidencePayloadV2 } from "../../domain/index.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";
import type { TeamDocumentChangesReader, TeamDocumentStoredChange } from "../../database/index.ts";
import { TEAM_DOCUMENT_NOTICE } from "./team-document.ts";

/** Changes per page, and their bytes: the numbers of the replay page. A page with changes holds at least one. */
export const MAX_TEAM_CHANGES = 256;
export const MAX_TEAM_CHANGES_BYTES = 8 * 1024 * 1024;
/** Segments one page reads from storage at once. */
const PAGE_READERS = 4;

/** Segments read from storage at once by all the pages of one server, and those that may wait. */
export const TEAM_CHANGES_READS_AT_ONCE = 32;
export const TEAM_CHANGES_READS_WAITING = 1024;

export type TeamChangesUnavailableReason =
  | "changes_unavailable"
  | "changes_malformed"
  | "payload_missing"
  | "payload_unavailable"
  | "invalid_segment"
  | "segment_mismatch";

export type TeamChange = {
  revision: number;
  segmentHash: string;
  /** The exact canonical bytes of the segment, as text. */
  segment: string;
  author: { givenName: string; familyName: string };
};

export type TeamChangesPage = {
  format: "ductura.team-changes.v1";
  notice: typeof TEAM_DOCUMENT_NOTICE;
  headRevision: number;
  headSegmentHash: string | null;
  baseSegmentHash: string | null;
  changes: TeamChange[];
  /** True while the record goes on after the last change of the page. */
  hasMore: boolean;
};

export type TeamChangesResult =
  | { status: "ready"; page: TeamChangesPage }
  | { status: "not_found" | "ahead" | "unauthenticated" | "aborted" }
  | { status: "unavailable"; reason: TeamChangesUnavailableReason };

/**
 * A reader that sends at most `atOnce` reads to storage. The rest wait in
 * order; past `waiting` a read is refused, so a slow storage costs these pages
 * and not the memory of the server.
 */
export function boundedPayloadReads(
  payloads: InstitutionEvidencePayloadReader,
  atOnce = TEAM_CHANGES_READS_AT_ONCE,
  waiting = TEAM_CHANGES_READS_WAITING,
): InstitutionEvidencePayloadReader {
  let running = 0;
  const queue: (() => void)[] = [];
  return {
    async readImmutable(input) {
      if (running < atOnce) running++;
      else if (queue.length >= waiting) throw new Error("too many waiting evidence reads");
      // The place of a finished read passes straight to the first that waits.
      else await new Promise<void>((resolve) => queue.push(resolve));
      try {
        return await payloads.readImmutable(input);
      } finally {
        const next = queue.shift();
        if (next === undefined) running--;
        else next();
      }
    },
  };
}

type ReadSegment = { text: string } | TeamChangesUnavailableReason;

/** The page after `fromRevision`. Access and the list come from one snapshot of `source`. */
export async function readTeamChangesPage(
  deps: {
    /** Already bound to the requesting session; decides access and lists the changes. */
    readonly source: TeamDocumentChangesReader;
    readonly payloads: InstitutionEvidencePayloadReader;
  },
  input: { readonly documentId: string; readonly fromRevision: number },
  signal?: AbortSignal,
): Promise<TeamChangesResult> {
  const found = await deps.source.readChanges(
    input.documentId,
    input.fromRevision,
    MAX_TEAM_CHANGES,
  );
  if (found.status !== "found") return found;

  // The database knows the size of every segment, so the page is closed before
  // anything is read and no segment is read in vain.
  let bytes = 0;
  const wanted: TeamDocumentStoredChange[] = [];
  for (const change of found.changes) {
    if (wanted.length > 0 && bytes + change.payloadBytes > MAX_TEAM_CHANGES_BYTES) break;
    wanted.push(change);
    bytes += change.payloadBytes;
  }

  const read = async (index: number): Promise<ReadSegment> => {
    const change = wanted[index]!;
    const predecessor = index === 0 ? found.baseSegmentHash : wanted[index - 1]!.segmentHash;
    let stored: Awaited<ReturnType<InstitutionEvidencePayloadReader["readImmutable"]>>;
    try {
      stored = await deps.payloads.readImmutable({
        institutionId: found.institutionId,
        evidencePackageId: found.evidencePackageId,
        segmentHash: change.segmentHash,
      });
    } catch {
      return "payload_unavailable";
    }
    if (stored.status === "not_found") return "payload_missing";
    if (stored.status !== "found") return "payload_unavailable";
    const payload = new Uint8Array(stored.bytes);
    const verified = await verifyCanonicalEvidencePayloadV2(payload);
    if (!verified.ok) return "invalid_segment";
    if (
      verified.sha256 !== change.segmentHash ||
      payload.byteLength !== change.payloadBytes ||
      verified.segment.predecessorSegmentHash !== predecessor ||
      verified.segment.documentId !== found.documentId
    ) {
      return "segment_mismatch";
    }
    return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(payload) };
  };

  // A few readers take the segments in order; the first failure or a closed
  // connection stops them all.
  const texts: string[] = [];
  let next = 0;
  let failure: TeamChangesUnavailableReason | null = null;
  const reader = async (): Promise<void> => {
    while (failure === null && signal?.aborted !== true && next < wanted.length) {
      const index = next++;
      const segment = await read(index);
      if (typeof segment === "string") failure ??= segment;
      else texts[index] = segment.text;
    }
  };
  await Promise.all(Array.from({ length: PAGE_READERS }, reader));
  if (failure !== null) return { status: "unavailable", reason: failure };
  if (signal?.aborted === true) return { status: "aborted" };

  return {
    status: "ready",
    page: {
      format: "ductura.team-changes.v1",
      notice: TEAM_DOCUMENT_NOTICE,
      headRevision: found.headRevision,
      headSegmentHash: found.headSegmentHash,
      baseSegmentHash: found.baseSegmentHash,
      changes: wanted.map((change, index) => ({
        revision: change.revision,
        segmentHash: change.segmentHash,
        segment: texts[index]!,
        author: { ...change.author },
      })),
      hasMore: input.fromRevision + wanted.length < found.headRevision,
    },
  };
}
