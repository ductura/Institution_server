// LEKTA-PRAVILA-PRI-PREDAJI (DAN-1671; migration 20261227520000): the rules a submitted work keeps.
// The click that submits recorded the Lekta release the server served and the profile the work
// followed; both readers below answer them for the submission that holds, and no row for a work in
// progress, withdrawn or returned, or one the caller has no relation with.
import { LEKTA_FIRST_RELEASE, type LektaRules, type LektaRulesOf } from "../../domain/index.ts";

import type { ActorTransaction } from "../index.ts";

const SQL = {
  /** For whoever may export the work of this document. */
  work: 'SELECT lekta_release AS "release", profile_id AS "profileId" FROM app.work_submitted_rules($1)',
  /** For the student of this assignment. */
  mine: 'SELECT lekta_release AS "release", profile_id AS "profileId" FROM app.my_submitted_rules($1::uuid)',
} as const;

/**
 * What the submission recorded. `release` null: the server named none, as only one from before the
 * record did; it served the first release. `profileId` null: the work followed no rules.
 */
export type SubmittedRules = { readonly release: string | null; readonly profileId: string | null };

const textOrNull = (value: unknown): value is string | null =>
  value === null || (typeof value === "string" && value !== "");

/** The recorded rules, or null without a submission that holds. Throws for a row it cannot vouch for. */
export async function readSubmittedRules(
  tx: Pick<ActorTransaction, "query">,
  of: keyof typeof SQL,
  id: string,
): Promise<SubmittedRules | null> {
  const { rows } = await tx.query<Record<string, unknown>>(SQL[of], [id]);
  const row = rows[0];
  if (row === undefined) return null;
  const { release, profileId } = row;
  if (rows.length > 1 || !textOrNull(release) || !textOrNull(profileId))
    throw new Error("submitted rules: row");
  return { release, profileId };
}

/**
 * The profile and the rules a work follows: those of its submission, or `profileId`, which it
 * follows now, in the current release. Null: no profile, or no package for it in that release.
 * Throws for a release the server does not know, so a submitted work never gets other rules.
 */
export function rulesInForce(
  submitted: SubmittedRules | null,
  profileId: string | null,
  rulesOf: LektaRulesOf,
): { profileId: string; rules: LektaRules } | null {
  const kept = submitted === null ? profileId : submitted.profileId;
  if (kept === null) return null;
  const rules =
    submitted === null ? rulesOf(kept) : rulesOf(kept, submitted.release ?? LEKTA_FIRST_RELEASE);
  return rules === null ? null : { profileId: kept, rules };
}
