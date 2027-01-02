// ED-NOV-21-SRV: what the name of a downloaded file is made of, for the student
// owner of the work alone. The owner's own rows find the assignment of the work;
// its title page (app.read_assignment_title_page) answers author, year and kind.
// A teacher has no such row, so the name never names a student to them, also
// under anonymous grading. Nothing is written and no RPC is new.
import type { WithActor } from "../index.ts";
import { TITLE_PAGE_WORK_TYPES, type TitlePageWorkType } from "../assignment-title-page/index.ts";

export type WorkFileNameFacts = {
  readonly author: string | null;
  readonly year: number;
  readonly workType: TitlePageWorkType;
};

/** Null when the caller is not the student of the work, or the database refuses. */
export type WorkFileNameReader = (
  token: string,
  documentId: string,
) => Promise<WorkFileNameFacts | null>;

const OWN = `SELECT p.assignment_id::text AS "assignmentId"
  FROM evidence.document d
  JOIN evidence.project p
    ON p.id = d.project_id AND p.institution_id = d.institution_id AND p.principal_id = d.principal_id
  WHERE d.id = $1
    AND d.principal_id = (SELECT app.current_user_id())
    AND d.institution_id = (SELECT app.current_institution_id())
    AND p.assignment_id IS NOT NULL
    AND app.work_document_in_assignment(d.id, p.assignment_id)`;
const TITLE_PAGE = `SELECT author, year, work_type AS "workType"
  FROM app.read_assignment_title_page($1::uuid)`;

/** The codes of a refusal: no open session, no access, not a value the function takes. */
const REFUSED: ReadonlySet<unknown> = new Set(["ZD401", "ZD403", "ZD422"]);

export function createWorkFileNameReader(withActor: WithActor): WorkFileNameReader {
  return async (token, documentId) => {
    try {
      return await withActor(token, async (tx) => {
        const own = (await tx.query<{ assignmentId: unknown }>(OWN, [documentId])).rows;
        const assignmentId = own[0]?.assignmentId;
        if (own.length !== 1 || typeof assignmentId !== "string") return null;
        const { rows } = await tx.query<Record<string, unknown>>(TITLE_PAGE, [assignmentId]);
        const [row] = rows;
        const workType = TITLE_PAGE_WORK_TYPES.find((type) => type === row?.workType);
        const author = row?.author;
        const year = row?.year;
        if (rows.length !== 1 || workType === undefined || !Number.isSafeInteger(year)) return null;
        if (author !== null && typeof author !== "string") return null;
        return { author, year: year as number, workType };
      });
    } catch (error) {
      if (error instanceof Error && "code" in error && REFUSED.has(error.code)) return null;
      throw error;
    }
  };
}
