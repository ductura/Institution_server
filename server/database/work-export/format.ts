// ED-PAPIR-WORD-SRV: the faculty's rules an export of a work follows, the same for its student
// and its teacher (PRODUCT §5 rule 5). app.work_export_format decides access as
// app.read_work_export does and names the Lekta profile of the work (the student's choice:
// the institution's profile, another one, or none); the rules package comes from the bundled
// catalogue. Null without a profile or a package: the export is then A4 as before. A row the
// port cannot vouch for throws, and the route answers 503. Nothing here writes.
import {
  facultyFormatOf,
  lektaPackageOf,
  type FacultyFormat,
  type LektaPackage,
} from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type WorkExportFormatReader = (
  token: string,
  documentId: string,
) => Promise<FacultyFormat | null>;

/** ED-PAPIR-WORD-SRV: without a reader of the faculty's rules the page is A4, as before. */
export const NO_EXPORT_FORMAT: WorkExportFormatReader = async () => null;

const SQL = 'SELECT outcome, mode, profile_id AS "profileId" FROM app.work_export_format($1)';
const MODES = new Set(["unit", "other", "free"]);

export function createWorkExportFormatReader(
  withActor: WithActor,
  packageOf: (profileId: string) => LektaPackage | null = lektaPackageOf,
): WorkExportFormatReader {
  return async (token, documentId) => {
    const { rows } = await withWork(withActor, token, documentId, (tx, { id }) =>
      tx.query<Record<string, unknown>>(SQL, [id]),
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
    if (profileId === null) return null;
    const pkg = packageOf(profileId);
    return pkg === null ? null : facultyFormatOf(profileId, pkg);
  };
}
