// FAK-4-SRV: the citation style somebody chose for a work: the template of its assignment, then
// the setting of its institution, at the moment of the submission the work follows, or now.
// app.work_chosen_citation_style decides access as app.work_export_format does and answers one
// not_found for every refusal (C-23). Null: nobody chose one, and the style is then the one Lekta
// holds for the faculty (workCitationStyleOf), never FPZG by default. A style of a newer server is
// "unknown": the work is then without a style, and its export is still made. `own` is what the
// student of the work chose, for a work without a confirmed style; one of a newer server is none.
import { PRINTED_STYLE_IDS, type PrintedStyleId } from "../../domain/index.ts";
import type { ActorTransaction } from "../index.ts";
import type { ResolvedWorkId } from "../work-ref/index.ts";

const SQL = `SELECT outcome, citation_style AS "style", student_style AS "own"
    FROM app.work_chosen_citation_style($1, $2::uuid)`;

export type ChosenStyle = {
  readonly style: PrintedStyleId | "unknown" | null;
  readonly own: PrintedStyleId | null;
};

const isTextOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === "string";
const printed = (style: string | null) =>
  PRINTED_STYLE_IDS.find((known) => known === style) ?? null;

/** `submissionId`: the submission the work follows (readFollowed), null for a work without one. */
export async function readChosenStyle(
  tx: ActorTransaction,
  id: ResolvedWorkId,
  submissionId: string | null,
): Promise<ChosenStyle | "not_found"> {
  const { rows } = await tx.query<Record<string, unknown>>(SQL, [id, submissionId]);
  const row = rows[0];
  if (rows.length !== 1 || row === undefined) throw new Error("work chosen style: rows");
  const { outcome, style, own } = row;
  if (outcome === "not_found" && style === null && own === null) return "not_found";
  if (outcome !== "found" || !isTextOrNull(style) || !isTextOrNull(own))
    throw new Error("work chosen style: row");
  return { style: style === null ? null : (printed(style) ?? "unknown"), own: printed(own) };
}
