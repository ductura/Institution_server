// FAK-4-SRV: the citation style of a work by itself, without its text: for the editor, which needs
// it before the first saved version, and the same for the student and the teacher (PRODUCT §5
// rule 5). It comes from the rules the export of the newest version follows: the submission whose
// profile and release are kept, or the profile of now. Everything is read in one transaction. A
// submission without a record of its rules has only the style somebody chose for it, never the one
// of now. A row the readers cannot vouch for throws, and the route answers 503.
// The writer stores what the student chose for the own work, which holds only while no confirmed
// source names a style. The database decides who may choose and refuses a submitted work and one
// whose template or setting names a style; what Lekta names only this server knows, so a choice
// against it is rolled back.
import {
  lektaRulesOf,
  workCitationStyleOf,
  type LektaRulesOf,
  type PrintedStyleId,
  type WorkCitationStyle,
} from "../../domain/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import { rulesInForce } from "../settings/index.ts";
import { withWork, type ResolvedWorkId } from "../work-ref/index.ts";
import { readChosenStyle } from "./chosen-style.ts";
import { readFollowed, readProfileNow } from "./format.ts";

export type WorkFacultyStyleReader = (
  token: string,
  documentId: string,
) => Promise<WorkCitationStyle | "not_found" | "unauthenticated">;

/** Stores the student's choice, null to take it back, and gives the style the work has then. */
export type WorkCitationStyleWriter = (
  token: string,
  documentId: string,
  style: PrintedStyleId | null,
) => Promise<WorkCitationStyle | "not_found" | "conflict" | "unauthenticated">;

const SET_SQL = "SELECT app.set_work_citation_style($1, $2) AS outcome";
/** Thrown inside the transaction, so the stored choice goes with it. */
class ConfirmedStyle extends Error {}

async function styleOf(tx: ActorTransaction, id: ResolvedWorkId, rulesOf: LektaRulesOf) {
  const followed = await readFollowed(tx, id, null);
  const chosen = await readChosenStyle(tx, id, followed?.submissionId ?? null);
  if (chosen === "not_found") return chosen;
  const inForce =
    followed !== null && followed.rules === null
      ? null
      : rulesInForce(followed?.rules ?? null, await readProfileNow(tx, id), rulesOf);
  return workCitationStyleOf(chosen.style, inForce, chosen.own);
}

// ZD401: no open session (DAN-85). Anything else is the route's 503.
function unauthenticated(error: unknown): "unauthenticated" {
  if (error instanceof Error && "code" in error && error.code === "ZD401") return "unauthenticated";
  throw error;
}

export function createWorkFacultyStyleReader(
  withActor: WithActor,
  rulesOf: LektaRulesOf = lektaRulesOf,
): WorkFacultyStyleReader {
  return (token, documentId) =>
    withWork(withActor, token, documentId, (tx, { id }) => styleOf(tx, id, rulesOf)).catch(
      unauthenticated,
    );
}

export function createWorkCitationStyleWriter(
  withActor: WithActor,
  rulesOf: LektaRulesOf = lektaRulesOf,
): WorkCitationStyleWriter {
  return async (token, documentId, style) => {
    try {
      return await withWork(withActor, token, documentId, async (tx, { id }) => {
        const { rows } = await tx.query<{ outcome: unknown }>(SET_SQL, [id, style]);
        const outcome = rows[0]?.outcome;
        if (outcome === "not_found" || outcome === "conflict") return outcome;
        if (rows.length !== 1 || outcome !== "saved") throw new Error("work citation style: row");
        const now = await styleOf(tx, id, rulesOf);
        if (now === "not_found") throw new Error("work citation style: refused after the choice");
        if (now.confirmed) throw new ConfirmedStyle();
        return now;
      });
    } catch (error) {
      return error instanceof ConfirmedStyle ? "conflict" : unauthenticated(error);
    }
  };
}
