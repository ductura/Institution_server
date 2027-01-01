// TEH-135: the public check of a printed drawing. One read of
// institution.public_work_drawing_match without a session (the token is null,
// so the database sees no actor and the route never reads the cookie: D-09).
// The database answers one boolean and nothing else leaves this file.
import type { WithActor } from "../database/index.ts";

export type PublicDrawingVerificationResult =
  | { readonly status: "ok"; readonly answer: { readonly match: boolean } }
  | { readonly status: "unavailable" };

/** Checks one pair of a printed drawing's QR: version id and SHA-256 of its file. */
export type PublicDrawingVerification = (
  versionId: string,
  sha256: string,
) => Promise<PublicDrawingVerificationResult>;

const VERSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const SQL = `SELECT institution.public_work_drawing_match($1::uuid, $2) AS "match"`;

export function createPublicDrawingVerification(withActor: WithActor): PublicDrawingVerification {
  return async (versionId, sha256) => {
    // A malformed value is the same match false as an unknown version.
    if (!VERSION_ID.test(versionId) || !SHA256.test(sha256)) {
      return { status: "ok", answer: { match: false } };
    }
    try {
      const match = await withActor(null, async (tx) => {
        const { rows } = await tx.query<{ match: unknown }>(SQL, [versionId, sha256]);
        return rows.length === 1 ? rows[0]?.match : undefined;
      });
      return typeof match === "boolean"
        ? { status: "ok", answer: { match } }
        : { status: "unavailable" };
    } catch {
      return { status: "unavailable" };
    }
  };
}
