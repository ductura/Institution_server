import {
  facultyFormatOf,
  lektaPackageOf,
  type FacultyFormat,
  type LektaPackage,
} from "../../domain/index.ts";

import type { WithActor } from "../index.ts";
import { createWorkRules } from "../work-rules/index.ts";

import { readTextCheckConfig } from "./text-check-config.ts";

// SRV-LEKTA-VEZA: the rules package of the Lekta profile the institution of an
// assignment has set (lekta.profile, SRV-7E; read as SRV-1101 reads it, in the
// caller's workspace), as format-rules takes it. Null when the assignment is
// not in the workspace, no profile is set or the catalogue has no package for
// the profile: the format rules then stay as they were. `packageOf` is the
// bundled catalogue; a test may pass another.
//
// SRV-PRAVILA-FAKULTETA: the student's choice for the work decides the profile
// (institution.work_rules_choice_of): unit, the default, keeps the
// institution's; other takes the chosen profile of the catalogue; free gives
// no package. A refused read of the choice (no student of the work) keeps the
// institution's profile, as before the choice existed.
export type LektaPackageOf = (profileId: string | null) => LektaPackage | null;

export async function readFacultyFormat(
  withActor: WithActor,
  token: string,
  assignmentId: string,
  packageOf: LektaPackageOf = lektaPackageOf,
): Promise<FacultyFormat | null> {
  const config = await readTextCheckConfig(withActor, token, assignmentId);
  if (config === null) return null;
  const choice = await createWorkRules(withActor).read(token, assignmentId);
  let profileId = config.lektaProfileId;
  if (choice.status === "read" && choice.choice.mode === "free") return null;
  if (choice.status === "read" && choice.choice.mode === "other")
    profileId = choice.choice.profileId;
  const pkg = packageOf(profileId);
  return profileId === null || pkg === null ? null : facultyFormatOf(profileId, pkg);
}

export type { FacultyFormat, LektaPackage };
