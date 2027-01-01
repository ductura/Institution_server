import {
  facultyFormatOf,
  lektaRulesOf,
  repositoryRequiredOf,
  type FacultyFormat,
  type LektaRulesOf,
  type RepositoryRequired,
} from "../../domain/index.ts";

import type { WithActor } from "../index.ts";

import { readSubmittedRules, rulesInForce } from "./submitted-rules.ts";
import { readLektaProfile } from "./text-check-config.ts";

// SRV-LEKTA-VEZA: the rules package of the Lekta profile a work follows, as format-rules takes it.
// Null when the assignment is not in the caller's workspace, the work follows no profile or the
// catalogue has no package for it: the format rules then stay as they were. `rulesOf` is the
// bundled catalogue with its history; a test may pass another.
//
// FAK-3-SRV: the database decides the profile (app.my_work_rules): the student's choice for the
// work, the setting of the institution, or the faculty that runs the course.
//
// LEKTA-PRAVILA-PRI-PREDAJI: readFacultyFormat names the rules the work follows now, submitted
// or not, as the first two routes promise; readSubmittedFacultyFormat gives a submitted work the
// rules of its submission.

/** The profile the student's work follows now, or null. */
async function profileOf(withActor: WithActor, token: string, id: string): Promise<string | null> {
  return (await readLektaProfile(withActor, token, id))?.lektaProfileId ?? null;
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

/** The rules of the submission, and before one the rules the work follows now. */
async function submittedRulesInForce(
  withActor: WithActor,
  token: string,
  assignmentId: string,
  rulesOf: LektaRulesOf,
) {
  const submitted = await withActor(token, (tx) => readSubmittedRules(tx, assignmentId));
  // A submitted work needs no profile of now.
  const now = submitted !== null ? null : await profileOf(withActor, token, assignmentId);
  return rulesInForce(submitted, now, rulesOf);
}

export async function readSubmittedFacultyFormat(
  withActor: WithActor,
  token: string,
  assignmentId: string,
  rulesOf: LektaRulesOf = lektaRulesOf,
): Promise<FacultyFormat | null> {
  const inForce = await submittedRulesInForce(withActor, token, assignmentId, rulesOf);
  return inForce === null ? null : facultyFormatOf(inForce.profileId, inForce.rules);
}

/** ED-NOV-02-SRV: what those rules ask of the details for the repository; no rules ask for nothing. */
export async function readRepositoryRequired(
  withActor: WithActor,
  token: string,
  assignmentId: string,
  rulesOf: LektaRulesOf = lektaRulesOf,
): Promise<RepositoryRequired[]> {
  const inForce = await submittedRulesInForce(withActor, token, assignmentId, rulesOf);
  return inForce === null ? [] : repositoryRequiredOf(inForce.rules);
}

export type { FacultyFormat };
