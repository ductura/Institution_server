// R-11: the versions of the drawings of a work with their places in the record
// the replay shows (app.read_replay_drawing_versions, 20270101130000). The
// database decides who reads (the relation of the replay and that of the
// drawings, C-23) and where a version stands; no time leaves it. Rows become
// camelCase only here and are checked whole: one broken row makes the answer
// unavailable, never a shorter list.
import { isSha256Hex } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type ReplayDrawingVersion = {
  /** The last segment received before the version; null before the first one. */
  readonly afterSegmentHash: string | null;
  readonly drawingId: string;
  readonly versionId: string;
  readonly title: string;
  readonly version: number;
  readonly summary: string | null;
  readonly preview: {
    readonly mediaType: string;
    readonly byteSize: number;
    readonly sha256: string;
  };
};

export type ReplayDrawingVersionsOutcome =
  | { readonly status: "ok"; readonly drawingVersions: readonly ReplayDrawingVersion[] }
  | { readonly status: "unauthenticated" | "not_found" | "unavailable" };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const READ = `SELECT after_segment_hash AS "afterSegmentHash", drawing_id::text AS "drawingId",
    version_id::text AS "versionId", title, version, summary, preview_media_type AS "mediaType",
    preview_byte_size AS "byteSize", preview_sha256 AS "sha256"
  FROM app.read_replay_drawing_versions($1) ORDER BY place_no`;

class Malformed extends Error {}

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isPositive = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function versionOf(row: Record<string, unknown>): ReplayDrawingVersion {
  const { afterSegmentHash, drawingId, versionId, title, version, summary } = row;
  const { mediaType, byteSize, sha256 } = row;
  if (
    (afterSegmentHash !== null && !isSha256Hex(afterSegmentHash)) ||
    !isUuid(drawingId) ||
    !isUuid(versionId) ||
    typeof title !== "string" ||
    !isPositive(version) ||
    (summary !== null && typeof summary !== "string") ||
    typeof mediaType !== "string" ||
    !isPositive(byteSize) ||
    !isSha256Hex(sha256)
  ) {
    throw new Malformed();
  }
  const preview = { mediaType, byteSize, sha256 };
  return { afterSegmentHash, drawingId, versionId, title, version, summary, preview };
}

function statusOf(thrown: unknown): "unauthenticated" | "not_found" | "unavailable" {
  const code = thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  if (code === "ZD401") return "unauthenticated";
  return code === "ZD403" ? "not_found" : "unavailable";
}

export async function readReplayDrawingVersions(
  withActor: WithActor,
  token: string,
  documentId: string,
): Promise<ReplayDrawingVersionsOutcome> {
  try {
    const { rows } = await withWork(withActor, token, documentId, (tx, { id }) =>
      tx.query<Record<string, unknown>>(READ, [id]),
    );
    return { status: "ok", drawingVersions: rows.map(versionOf) };
  } catch (thrown) {
    return { status: statusOf(thrown) };
  }
}
