import { enabledCheckIdsFor, lektaProfileOf } from "../../domain/index.ts";

import { readMySubmittedCitationStyle } from "./citation-style.ts";

import type { ActorTransaction, WithActor } from "../index.ts";

// SRV-1101 (C-12): the text check configuration of the institution of an
// assignment in the caller's workspace. One withActor transaction: the
// assignment must be in app.student_workspace() (the access of the work
// itself), then the institution settings the caller may read
// (settings.read_institution_values, SRV-7E). Of the caller's work only the time
// of its live submission is used, by readMySubmittedCitationStyle (ARH-E5).
// INT-31: a mentored assignment (no course) is in the sibling workspace.
const IN_WORKSPACE = `SELECT 1 FROM app.student_workspace() WHERE assignment_id = $1::uuid
  UNION ALL SELECT 1 FROM app.student_mentored_workspace() WHERE assignment_id = $1::uuid`;
const SETTINGS = "SELECT key, value FROM settings.read_institution_values()";
// LEKTA-SAVJETI-POPIS-SRV: the faculty's rules of the version the assignment
// was created under (no row without one: nothing is switched off).
const DISABLED = `SELECT rules -> 'disabledTextChecks' AS "disabledTextChecks"
  FROM app.assignment_institution_config($1::uuid)`;

export type TextCheckConfig = {
  enabledCheckIds: string[];
  lektaProfileId: string | null;
  citationStyle: string;
};

/** The Lekta profile of the institution of the assignment, or null outside the workspace. */
async function profileIn(
  tx: ActorTransaction,
  assignmentId: string,
): Promise<{ lektaProfileId: string | null } | null> {
  const found = await tx.query(IN_WORKSPACE, [assignmentId]);
  if (found.rows.length === 0) return null;
  const { rows } = await tx.query<{ key: string | null; value: unknown }>(SETTINGS);
  // No stored profile row: null. The catalogue default is not the institution's choice.
  return {
    lektaProfileId: lektaProfileOf(rows.find((row) => row.key === "lekta.profile")?.value),
  };
}

/**
 * The Lekta profile alone, or null outside the workspace: a reader of the profile must not
 * depend on the citation style.
 */
export function readLektaProfile(
  withActor: WithActor,
  token: string,
  assignmentId: string,
): Promise<{ lektaProfileId: string | null } | null> {
  return withActor(token, (tx) => profileIn(tx, assignmentId));
}

/** The configuration, or null when the assignment is not in the caller's workspace. */
export async function readTextCheckConfig(
  withActor: WithActor,
  token: string,
  assignmentId: string,
): Promise<TextCheckConfig | null> {
  return withActor(token, async (tx) => {
    const profile = await profileIn(tx, assignmentId);
    if (profile === null) return null;
    const { lektaProfileId } = profile;
    const citationStyle = await readMySubmittedCitationStyle(tx, assignmentId);
    const faculty = await tx.query<{ disabledTextChecks?: unknown }>(DISABLED, [assignmentId]);
    const enabledCheckIds = enabledCheckIdsFor(lektaProfileId, faculty.rows[0]?.disabledTextChecks);
    return { enabledCheckIds, lektaProfileId, citationStyle };
  });
}
