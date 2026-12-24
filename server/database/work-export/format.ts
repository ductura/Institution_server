// ED-PAPIR-WORD-SRV: the faculty's rules an export of a work follows, the same for its student
// and its teacher (PRODUCT §5 rule 5). app.work_export_format decides access as
// app.read_work_export does and names the Lekta profile of the work (the student's choice:
// the institution's profile, another one, or none); the rules package comes from the bundled
// catalogue. LEKTA-PRAVILA-PRI-PREDAJI: a submitted work (app.work_submitted_rules) keeps the
// profile and the release it recorded, so its later exports have the same page. Null without a profile or a package: the export is then A4 as before. A row the
// port cannot vouch for throws, and the route answers 503. Nothing here writes.
import {
  facultyFormatOf,
  lektaRulesOf,
  type FacultyFormat,
  type LektaRulesOf,
} from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { readSubmittedRules, rulesInForce } from "../settings/index.ts";
import { withWork } from "../work-ref/index.ts";

/**
 * `textIsSubmitted`: the caller holds the text of a submission. When that submission was withdrawn
 * in the meantime the reader throws, so submitted text never goes out with the rules of now.
 */
export type WorkExportFormatReader = (
  token: string,
  documentId: string,
  textIsSubmitted?: boolean,
) => Promise<FacultyFormat | null>;

/** ED-PAPIR-WORD-SRV: without a reader of the faculty's rules the page is A4, as before. */
export const NO_EXPORT_FORMAT: WorkExportFormatReader = async () => null;

const SQL = 'SELECT outcome, mode, profile_id AS "profileId" FROM app.work_export_format($1)';
const MODES = new Set(["unit", "other", "free"]);

export function createWorkExportFormatReader(
  withActor: WithActor,
  rulesOf: LektaRulesOf = lektaRulesOf,
): WorkExportFormatReader {
  return async (token, documentId, textIsSubmitted = false) => {
    const { rows, submitted } = await withWork(
      withActor,
      token,
      documentId,
      async (tx, { id }) => ({
        rows: (await tx.query<Record<string, unknown>>(SQL, [id])).rows,
        submitted: await readSubmittedRules(tx, "work", id),
      }),
    );
    const row = rows[0];
    if (rows.length !== 1 || row === undefined) throw new Error("work export format: rows");
    const { outcome, mode, profileId } = row;
    if (outcome === "not_found" && mode === null && profileId === null) return null;
    if (
      outcome !== "found" ||
      typeof mode !== "string" ||
      !MODES.has(mode) ||
      (profileId !== null && typeof profileId !== "string") ||
      (mode === "free" && profileId !== null) ||
      (mode === "other" && profileId === null)
    )
      throw new Error("work export format: row");
    if (textIsSubmitted && submitted === null) throw new Error("work export format: withdrawn");
    const inForce = rulesInForce(submitted, profileId, rulesOf);
    return inForce === null ? null : facultyFormatOf(inForce.profileId, inForce.rules);
  };
}
