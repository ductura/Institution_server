import {
  type ActorTransaction,
  createReplaySource,
  type ReplaySourceResult,
  type WithActor,
  withWork,
  workVersionsPageOf,
} from "../../database/index.ts";
import { verifyCanonicalEvidencePayloadV2 } from "../../evidence/index.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";

type Snapshot = { body: string; hash: string };
type Snapshots =
  | { status: "found"; snapshots: Snapshot[]; submittedHash?: string }
  | { status: "not_found" | "unauthenticated" | "unavailable" };

// A present member of a team reads its shared document as its holder does.
const VIEWER_SQL = `SELECT CASE
  WHEN EXISTS (SELECT 1 FROM evidence.document d
                WHERE d.id = $1 AND d.institution_id = actor.institution_id
                  AND (d.principal_id = actor.user_id
                       OR d.id = ANY (app.evidence_visible_keys(
                         actor.institution_id::text || '/' || actor.user_id::text, 't')))) THEN 'owner'
  WHEN EXISTS (
    SELECT 1 FROM institution.mentorship m
    JOIN institution.assignment a ON a.mentorship_id = m.id AND a.institution_id = m.institution_id
    CROSS JOIN LATERAL app.assignment_works(a.id) w
    WHERE m.mentor_id = actor.user_id AND m.institution_id = actor.institution_id
      AND institution.actor_mentorship_role(m.id) = 'teacher'
      AND w.student_id = m.student_id AND w.document_id = $1
  ) THEN 'mentor'
  END AS viewer
  FROM app.current_actor() actor WHERE actor.user_id IS NOT NULL`;

const VERSIONS_SQL = `SELECT outcome, kind, revision::text AS revision,
    saved_minute AS "savedMinute", after_deadline AS "afterDeadline"
  FROM app.read_work_versions($1) v
  ORDER BY v.revision DESC, v.kind DESC`;

// Reconstruction checkpoints are sparse. The original store is keyed by
// the committed hash and still supplies other available exact revisions.
const OWNER_SNAPSHOT_SQL = `SELECT COALESCE(c.body, legacy.body) AS body, r.content_hash AS hash
  FROM evidence.document_revision r
  LEFT JOIN LATERAL (
    SELECT checkpoint.body FROM app.read_own_reconstruction_checkpoint($1, $2::bigint) checkpoint
    WHERE checkpoint.revision = r.revision AND checkpoint.content_hash = r.content_hash
  ) c ON true
  LEFT JOIN LATERAL (
    SELECT checkpoint.body FROM app.read_replay_checkpoints($1, ARRAY[r.content_hash]) checkpoint
    WHERE c.body IS NULL
  ) legacy ON true
  WHERE r.document_id = $1 AND r.revision = $2::bigint`;

const SUBMITTED_SQL = `SELECT body, content_hash AS hash
  FROM collaboration.read_live_state($1, NULL) WHERE outcome = 'submitted'`;
// A completed response explicitly sends a revision for review. A request to
// change the text, a declined response and an autosave do not send a version.
const REVIEW_EXISTS_SQL = `SELECT EXISTS (
  SELECT 1 FROM collaboration.list_revision_requests($1)
  WHERE response_kind = 'done' AND response_revision = $2::bigint
) AS sent`;

const NOT_FOUND = { status: "not_found" } as const;
const UNAUTHENTICATED = { status: "unauthenticated" } as const;
const UNAVAILABLE = { status: "unavailable" } as const;

function accessFailure(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (code === "ZD401") return UNAUTHENTICATED;
  if (code === "ZD403") return NOT_FOUND;
  throw error;
}

async function viewerOf(tx: ActorTransaction, documentId: string) {
  const { rows } = await tx.query<{ viewer: unknown }>(VIEWER_SQL, [documentId]);
  if (rows.length === 0) return UNAUTHENTICATED;
  const viewer = rows[0]?.viewer;
  return rows.length === 1 && (viewer === "owner" || viewer === "mentor") ? viewer : NOT_FOUND;
}

type ReplaySourceFound = Extract<ReplaySourceResult, { status: "found" }>;

/** The document hash a verified immutable segment of `revision` ends with. */
async function finalHashOf(
  payloads: InstitutionEvidencePayloadReader,
  source: ReplaySourceFound,
  revision: number,
): Promise<string | null> {
  const segmentHash = source.segmentHashes[revision - 1];
  if (segmentHash === undefined) return null;
  const stored = await payloads.readImmutable({
    institutionId: source.institutionId,
    evidencePackageId: source.evidencePackageId,
    segmentHash,
  });
  if (stored.status !== "found") return null;
  const verified = await verifyCanonicalEvidencePayloadV2(stored.bytes);
  if (
    !verified.ok ||
    verified.sha256 !== segmentHash ||
    verified.segment.documentId !== source.documentId ||
    verified.segment.predecessorSegmentHash !== (source.segmentHashes[revision - 2] ?? null)
  ) {
    return null;
  }
  return verified.segment.finalDocumentHash;
}

/**
 * A version sent for review, for the mentor. With `submission` set, also the
 * hash of the submitted version, from the same verified chain: no read of the
 * submitted text, so no read of it is recorded that the mentor did not make.
 * `ref` is the id the caller knows the work by: the source resolves it again.
 */
async function reviewSnapshot(
  tx: ActorTransaction,
  payloads: InstitutionEvidencePayloadReader,
  ref: string,
  revision: number,
  submission: number | undefined,
): Promise<{ snapshot: Snapshot; submittedHash?: string } | null> {
  const replay = createReplaySource((_token, run) => run(tx), "");
  const source = await replay.readSource(ref);
  if (source.status !== "found") return null;
  const hash = await finalHashOf(payloads, source, revision);
  if (hash === null) return null;
  const checkpoints = await replay.readCheckpoints(ref, [hash]);
  const body = checkpoints.status === "found" ? checkpoints.texts.get(hash) : undefined;
  if (body === undefined) return null;
  if (submission === undefined) return { snapshot: { body, hash } };
  // Unavailable (503) on purpose when the submitted revision's segment cannot
  // be read or verified: the same store just served this version's segment, so
  // that is an outage, as for the owner's path below, never a silent "not the
  // submitted text" or a version shown without the answer it was asked for.
  const submittedHash = await finalHashOf(payloads, source, submission);
  return submittedHash === null ? null : { snapshot: { body, hash }, submittedHash };
}

export function createTimeMachineStore(
  withActor: WithActor,
  payloads: InstitutionEvidencePayloadReader,
) {
  async function read(
    token: string,
    ref: string,
    revisions: readonly number[],
  ): Promise<Snapshots> {
    try {
      return await withWork(withActor, token, ref, async (tx, { id: documentId, shownId }) => {
        const viewer = await viewerOf(tx, documentId);
        if (typeof viewer !== "string") return viewer;
        const page = workVersionsPageOf((await tx.query(VERSIONS_SQL, [documentId])).rows, null);
        if (page.status !== "found") return page.status === "not_found" ? NOT_FOUND : UNAVAILABLE;
        const submission = page.versions.find((item) => item.kind === "submission")?.revision;
        const requested: { revision: number; submitted: boolean }[] = [];
        for (const revision of revisions) {
          if (submission !== undefined && revision > submission) return NOT_FOUND;
          const submitted = submission === revision;
          if (!submitted && (viewer === "mentor" || revisions.length > 1)) {
            const { rows } = await tx.query<{ sent: boolean }>(REVIEW_EXISTS_SQL, [
              documentId,
              revision,
            ]);
            if (rows[0]?.sent !== true) return NOT_FOUND;
          }
          requested.push({ revision, submitted });
        }

        const single = revisions.length === 1;
        const snapshots: Snapshot[] = [];
        let submittedHash: string | undefined;
        for (const { revision, submitted } of requested) {
          if (viewer === "mentor" && !submitted) {
            const review = await reviewSnapshot(
              tx,
              payloads,
              shownId,
              revision,
              single ? submission : undefined,
            );
            if (review === null) return UNAVAILABLE;
            snapshots.push(review.snapshot);
            submittedHash = review.submittedHash;
            continue;
          }
          const { rows } =
            viewer === "owner"
              ? await tx.query(OWNER_SNAPSHOT_SQL, [documentId, revision])
              : await tx.query(SUBMITTED_SQL, [documentId]);
          const row = rows[0];
          if (row === undefined) return submitted || revisions.length > 1 ? UNAVAILABLE : NOT_FOUND;
          if (viewer === "owner" && row.body === null && !submitted && revisions.length === 1) {
            return NOT_FOUND;
          }
          if (rows.length !== 1 || typeof row.body !== "string" || typeof row.hash !== "string") {
            return UNAVAILABLE;
          }
          snapshots.push({ body: row.body, hash: row.hash });
        }
        // PRIKAZ-RADA-SRV-POLJA: the hash of the submitted version, so one version
        // can say whether it is the submitted text. The submitted version is its
        // own; the mentor's earlier version took it from the verified chain above;
        // the owner's earlier version reads it with the owner's own query, which
        // records no read. Only for a single version of a submitted work.
        if (submission !== undefined && single && submittedHash === undefined) {
          if (requested[0]?.submitted === true) {
            submittedHash = snapshots[0]!.hash;
          } else if (viewer === "owner") {
            const { rows } = await tx.query(OWNER_SNAPSHOT_SQL, [documentId, submission]);
            if (rows.length !== 1 || typeof rows[0]?.hash !== "string") return UNAVAILABLE;
            submittedHash = rows[0].hash;
          }
        }
        // The app RPCs recheck replay access. Recheck the narrower mentorship
        // as well before releasing any content, including after a storage read.
        const currentViewer = await viewerOf(tx, documentId);
        if (currentViewer !== viewer) {
          return typeof currentViewer === "string" ? NOT_FOUND : currentViewer;
        }
        return submittedHash === undefined
          ? { status: "found", snapshots }
          : { status: "found", snapshots, submittedHash };
      });
    } catch (error) {
      return accessFailure(error);
    }
  }

  return { read };
}

export type TimeMachineStore = ReturnType<typeof createTimeMachineStore>;
