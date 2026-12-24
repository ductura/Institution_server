import {
  facultyFormatOf,
  lektaRulesOf,
  type FacultyFormat,
  type LektaRulesOf,
} from "../../domain/index.ts";

import type { WithActor } from "../index.ts";
import { createWorkRules } from "../work-rules/index.ts";

import { readSubmittedRules, rulesInForce } from "./submitted-rules.ts";
import { readLektaProfile } from "./text-check-config.ts";

// SRV-LEKTA-VEZA: the rules package of the Lekta profile the institution of an
// assignment has set (lekta.profile, SRV-7E; read as SRV-1101 reads it, in the
// caller's workspace), as format-rules takes it. Null when the assignment is
// not in the workspace, no profile is set or the catalogue has no package for
// the profile: the format rules then stay as they were. `rulesOf` is the
// bundled catalogue with its history; a test may pass another.
//
// SRV-PRAVILA-FAKULTETA: the student's choice for the work decides the profile
// (institution.work_rules_choice_of): unit, the default, keeps the
// institution's; other takes the chosen profile of the catalogue; free gives
// no package. A refused read of the choice (no student of the work) keeps the
// institution's profile, as before the choice existed.
//
// LEKTA-PRAVILA-PRI-PREDAJI: readFacultyFormat names the rules the work follows now, submitted
// or not, as the first two routes promise; readSubmittedFacultyFormat gives a submitted work the
// rules of its submission.

/** The profile the student's work follows now, or null. */
async function profileOf(withActor: WithActor, token: string, id: string): Promise<string | null> {
  const profile = await readLektaProfile(withActor, token, id);
  if (profile === null) return null;
  const choice = await createWorkRules(withActor).read(token, id);
  if (choice.status !== "read" || choice.choice.mode === "unit") return profile.lektaProfileId;
  return choice.choice.mode === "other" ? choice.choice.profileId : null;
}

export async function readFacultyFormat(
  withActor: WithActor,
  token: string,
  assignmentId: string,
  rulesOf: LektaRulesOf = lektaRulesOf,
): Promise<FacultyFormat | null> {
  const inForce = rulesInForce(null, await profileOf(withActor, token, assignmentId), rulesOf);
  return inForce === null ? null : facultyFormatOf(inForce.profileId, inForce.rules);
}

export async function readSubmittedFacultyFormat(
  withActor: WithActor,
  token: string,
  assignmentId: string,
  rulesOf: LektaRulesOf = lektaRulesOf,
): Promise<FacultyFormat | null> {
  const submitted = await withActor(token, (tx) => readSubmittedRules(tx, "mine", assignmentId));
  // A recorded submission needs no profile of now.
  const now = submitted?.release ? null : await profileOf(withActor, token, assignmentId);
  const inForce = rulesInForce(submitted, now, rulesOf);
  return inForce === null ? null : facultyFormatOf(inForce.profileId, inForce.rules);
}

export type { FacultyFormat };
