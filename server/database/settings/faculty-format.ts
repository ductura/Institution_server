import { facultyFormatOf, lektaPackageOf, type FacultyFormat } from "../../domain/index.ts";

import type { WithActor } from "../index.ts";

import { readTextCheckConfig } from "./text-check-config.ts";

// SRV-LEKTA-VEZA: the rules package of the Lekta profile the institution of an
// assignment has set (lekta.profile, SRV-7E; read as SRV-1101 reads it, in the
// caller's workspace), as format-rules takes it. Null when the assignment is
// not in the workspace, no profile is set or the catalogue has no package for
// the profile: the format rules then stay as they were.
export async function readFacultyFormat(
  withActor: WithActor,
  token: string,
  assignmentId: string,
): Promise<FacultyFormat | null> {
  const config = await readTextCheckConfig(withActor, token, assignmentId);
  const profileId = config?.lektaProfileId ?? null;
  const pkg = lektaPackageOf(profileId);
  return profileId === null || pkg === null ? null : facultyFormatOf(profileId, pkg);
}

export type { FacultyFormat };
