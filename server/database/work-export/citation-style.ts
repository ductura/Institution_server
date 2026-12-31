// FAK-4-SRV: the citation style of a work by itself, without its text: for the editor, which needs
// it before the first saved version, and the same for the student and the teacher (PRODUCT §5
// rule 5). It comes from the rules the export of the newest version follows: the submission whose
// profile and release are kept, or the profile of now. Everything is read in one transaction. A
// submission without a record of its rules has only the style somebody chose for it, never the one
// of now. A row the readers cannot vouch for throws, and the route answers 503. Nothing here writes.
import {
  lektaRulesOf,
  workCitationStyleOf,
  type LektaRulesOf,
  type WorkCitationStyle,
} from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { rulesInForce } from "../settings/index.ts";
import { withWork } from "../work-ref/index.ts";
import { readChosenStyle } from "./chosen-style.ts";
import { readFollowed, readProfileNow } from "./format.ts";

export type WorkFacultyStyleReader = (
  token: string,
  documentId: string,
) => Promise<WorkCitationStyle | "not_found" | "unauthenticated">;

export function createWorkFacultyStyleReader(
  withActor: WithActor,
  rulesOf: LektaRulesOf = lektaRulesOf,
): WorkFacultyStyleReader {
  return async (token, documentId) => {
    try {
      return await withWork(withActor, token, documentId, async (tx, { id }) => {
        const followed = await readFollowed(tx, id, null);
        const chosen = await readChosenStyle(tx, id, followed?.submissionId ?? null);
        if (chosen === "not_found") return chosen;
        const inForce =
          followed !== null && followed.rules === null
            ? null
            : rulesInForce(followed?.rules ?? null, await readProfileNow(tx, id), rulesOf);
        return workCitationStyleOf(chosen.style, inForce);
      });
    } catch (error) {
      // ZD401: no open session (DAN-85). Anything else is the route's 503.
      if (error instanceof Error && "code" in error && error.code === "ZD401")
        return "unauthenticated";
      throw error;
    }
  };
}
