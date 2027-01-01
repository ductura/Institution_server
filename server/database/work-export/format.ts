// ED-PAPIR-WORD-SRV: the faculty's rules an export of a work follows, the same for its student
// and its teacher (PRODUCT §5 rule 5). app.work_export_format decides access as
// app.read_work_export does and names the Lekta profile of the work (the student's choice:
// the institution's profile, another one, or none); the rules package comes from the bundled
// catalogue. LEKTA-IZVOZ-VERZIJE (DAN-1677, attack plan Ductus#2089): app.work_export_rules names
// the submission the export follows: the latest one of the asked version, also when it was
// returned, withdrawn or replaced, otherwise the one that holds. Its profile and release are kept,
// so later exports have the same page. Null without a profile or a package: the export is then A4
// as before. LEKTA-IZVOZ-STIL (DAN-1678): the style of the citations comes from the same submission,
// in the same transaction, or is the one of now without a submission. LEKTA-INACICA-ISPISA (DAN-1684,
// attack plan Ductus#2102): so does the version of our printing the submission was made under; one
// this code cannot print throws and is never printed as another. A row the port cannot vouch for throws, and the route answers 503. Nothing here writes.
import {
  facultyFormatOf,
  isKnownPrintVersion,
  lektaRulesOf,
  PRINTED_STYLE_IDS,
  RECORDED_PRINT_VERSION,
  FACULTY_STYLE_SINCE,
  workCitationStyleOf,
  type FacultyFormat,
  type LektaRulesOf,
  type PrintedStyleId,
  type WorkFields,
  type WorkCitationStyle,
} from "../../domain/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import {
  printVersionOf,
  readExportCitationStyle,
  rulesInForce,
  type SubmittedRules,
} from "../settings/index.ts";
import { withWork, workNamesWithheld, type ResolvedWorkId } from "../work-ref/index.ts";
import { readChosenStyle } from "./chosen-style.ts";

/**
 * What an export takes from the faculty: the rules of the page, null without any, and the style; and
 * the version of our printing: the one of the submission it follows, or the recorded one without any.
 * `workCitationStyle` (FAK-4-SRV): the style the faculty has, as work.citation-style.get answers it;
 * `citationStyle` is what the files are printed in: its family once it is confirmed or the student chose it.
 */
export type WorkExportFormat = {
  readonly faculty: FacultyFormat | null;
  readonly citationStyle: PrintedStyleId;
  readonly workCitationStyle: WorkCitationStyle;
  /** The faculty's spec whose templates write the literature; absent: the entries of the family. */
  readonly citationSpec?: string;
  readonly printVersion: number;
  /** What the fields "title" and "mentor" of the text print, of the same submission. */
  readonly fields: WorkFields;
  /** Set when the caller may not be told who wrote the work: no time of it is printed. */
  readonly dateHidden?: true;
};

/**
 * Asked before the text is read, it notes the submission the export follows; the function it gives
 * reads the rules after the text, with the kind of the text read. That one throws when the
 * submission is another one by then, so the text of one submission never goes out with the rules
 * of another or of now, and when the submission has no record of its rules or no citation style.
 */
export type WorkExportFormatReader = (
  token: string,
  documentId: string,
  revision: number | null,
) => Promise<(text: "saved" | "submitted") => Promise<WorkExportFormat>>;

type Row = Record<string, unknown>;
type Transaction = ActorTransaction;
/** The submission an export follows; `rules` null: it has no record of them. */
export type Followed = { readonly submissionId: string; readonly rules: SubmittedRules | null };

const FORMAT_SQL =
  'SELECT outcome, mode, profile_id AS "profileId" FROM app.work_export_format($1)';
const RULES_SQL = `SELECT outcome, submission_id AS "submissionId", rules_source AS "source",
    lekta_release AS "release", profile_id AS "profileId" FROM app.work_export_rules($1, $2::bigint)`;
const PRINT_VERSION_SQL = 'SELECT app.work_export_print_version($1, $2::uuid) AS "printVersion"';
const FIELDS_SQL = "SELECT title, mentor FROM app.work_export_print_fields($1, $2::uuid)";
const MODES = new Set(["unit", "other", "free"]);
const SOURCES = new Set(["click", "history", "found"]);

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value);

/** The submission the export of this version follows, or null for the rules of now. */
export async function readFollowed(
  tx: Transaction,
  id: string,
  revision: number | null,
): Promise<Followed | null> {
  const { rows } = await tx.query<Row>(RULES_SQL, [id, revision]);
  const row = rows[0];
  if (rows.length !== 1 || row === undefined) throw new Error("work export rules: rows");
  const { outcome, submissionId, source, release, profileId } = row;
  if (outcome === "none" || outcome === "not_found") return null;
  if (
    outcome !== "submitted" ||
    !isText(submissionId) ||
    !isTextOrNull(source) ||
    (source !== null && !SOURCES.has(source)) ||
    !isTextOrNull(release) ||
    !isTextOrNull(profileId)
  )
    throw new Error("work export rules: row");
  return { submissionId, rules: source === null ? null : { release, profileId } };
}

/** The profile the work follows now; null without one, and for a work the caller may not export. */
export async function readProfileNow(tx: Transaction, id: string): Promise<string | null> {
  const { rows } = await tx.query<Row>(FORMAT_SQL, [id]);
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
  return profileId;
}

/** A style this server cannot print, from a newer setting, is FPZG, as on the sheet. */
export function printedStyleOf(style: string): PrintedStyleId {
  return PRINTED_STYLE_IDS.find((id) => id === style) ?? "fpzg";
}

/** The access to the work was decided with its text, so a refusal here is a failure, not a 404. */
async function readStyle(tx: Transaction, id: ResolvedWorkId, followed: Followed | null) {
  try {
    return printedStyleOf(await readExportCitationStyle(tx, id, followed?.submissionId ?? null));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ZD403")
      throw new Error("work export format: citation style refused", { cause: error });
    throw error;
  }
}

/**
 * The version of our printing the submission was made under; throws for one this code does not know
 * (0: none was recorded).
 */
export async function requireKnownPrintVersion(
  tx: Transaction,
  id: string,
  followed: Followed,
): Promise<number> {
  const { rows } = await tx.query<Row>(PRINT_VERSION_SQL, [id, followed.submissionId]);
  const version = printVersionOf(rows[0]?.printVersion);
  if (rows.length !== 1 || !isKnownPrintVersion(version))
    throw new Error("work export print version: not known");
  return version;
}

/** A row the port can vouch for: a work always has a title, its mentor may have no name. */
export function workFieldsOf(row: Record<string, unknown> | undefined): WorkFields {
  const { title, mentor } = row ?? {};
  if (!isText(title) || !isTextOrNull(mentor)) throw new Error("work export print fields: row");
  return { title, mentor };
}

/** The title and the mentor of the submission the print follows, or of now without one (ED-POB-132). */
export async function readWorkFields(
  tx: Transaction,
  id: ResolvedWorkId,
  followed: Followed | null,
): Promise<WorkFields> {
  const { rows } = await tx.query<Row>(FIELDS_SQL, [id, followed?.submissionId ?? null]);
  if (rows.length !== 1) throw new Error("work export print fields: rows");
  return workFieldsOf(rows[0]);
}

export function createWorkExportFormatReader(
  withActor: WithActor,
  rulesOf: LektaRulesOf = lektaRulesOf,
): WorkExportFormatReader {
  return async (token, documentId, revision) => {
    let before: Followed | null;
    try {
      before = await withWork(withActor, token, documentId, (tx, { id }) =>
        readFollowed(tx, id, revision),
      );
    } catch (error) {
      // ZD401: no open session, which the reader of the text answers; no rules without it.
      if (error instanceof Error && "code" in error && error.code === "ZD401")
        return () => Promise.reject(error);
      throw error;
    }
    return async (text) => {
      const { after, now, citationStyle, chosen, printVersion, fields, withheld } = await withWork(
        withActor,
        token,
        documentId,
        async (tx, { id }) => {
          const followed = await readFollowed(tx, id, revision);
          const printVersion =
            followed === null
              ? RECORDED_PRINT_VERSION
              : await requireKnownPrintVersion(tx, id, followed);
          return {
            printVersion,
            after: followed,
            now: await readProfileNow(tx, id),
            citationStyle: await readStyle(tx, id, followed),
            fields: await readWorkFields(tx, id, followed),
            chosen: await readChosenStyle(tx, id, followed?.submissionId ?? null),
            // Asked last, so the answer holds for what was read.
            withheld: await workNamesWithheld(tx, id),
          };
        },
      );
      if (after?.submissionId !== before?.submissionId || (text === "submitted" && after === null))
        throw new Error("work export rules: another submission meanwhile");
      if (after !== null && after.rules === null)
        throw new Error("work export rules: not recorded");
      if (chosen === "not_found") throw new Error("work export format: chosen style refused");
      const inForce = rulesInForce(after?.rules ?? null, now, rulesOf);
      const faculty = inForce === null ? null : facultyFormatOf(inForce.profileId, inForce.rules);
      const workCitationStyle = workCitationStyleOf(chosen.style, inForce, chosen.own);
      // The confirmed style of the faculty, or the one the student chose where none is confirmed.
      // A style chosen by the template or the setting is already the one the database prints.
      // A submitted work changes only from the version that records the style of the work.
      const applies =
        chosen.style === null &&
        (workCitationStyle.confirmed || chosen.own !== null) &&
        (after === null || printVersion >= FACULTY_STYLE_SINCE);
      return {
        faculty,
        citationStyle: (applies ? workCitationStyle.family : null) ?? citationStyle,
        workCitationStyle,
        printVersion,
        fields,
        ...(applies && workCitationStyle.id !== null && { citationSpec: workCitationStyle.id }),
        ...(withheld && { dateHidden: true as const }),
      };
    };
  };
}
