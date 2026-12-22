import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

// ARH-E5: the one reader of which citation style holds; the database resolves
// it: the style of the assignment's template, then citation.style of the
// institution, fpzg when neither names one (20261227462000). Two answers: what
// holds now, for a submitted work too (20261227380600), and the style of a
// work, which a live submission freezes at the value of its moment
// (20261227380700, D-332).
const MINE = "SELECT app.my_citation_style($1::uuid) AS style";
const MINE_SUBMITTED = "SELECT app.my_submitted_citation_style($1::uuid) AS style";
const OF_WORK = "SELECT app.work_citation_style($1) AS style";
const OF_WORK_SUBMITTED = "SELECT app.work_submitted_citation_style($1) AS style";

/** The app.<function> a query calls, for the message of a broken answer. */
const calledBy = (sql: string) => /app\.\w+/u.exec(sql)?.[0];

async function readMine(tx: ActorTransaction, sql: string, assignmentId: string): Promise<string> {
  const { rows } = await tx.query<{ style: unknown }>(sql, [assignmentId]);
  const style = rows[0]?.style;
  if (typeof style !== "string") throw new Error(`${calledBy(sql)} gave no style`);
  return style;
}

async function readOfWork(
  tx: ActorTransaction,
  sql: string,
  documentId: string,
): Promise<string | null> {
  const { rows } = await tx.query<{ style: unknown }>(sql, [documentId]);
  const style = rows[0]?.style;
  if (style !== null && typeof style !== "string") {
    throw new Error(`${calledBy(sql)} gave no style`);
  }
  return style;
}

/** The style of the caller's own work, frozen by a live submission; the caller must be its student. */
export function readMySubmittedCitationStyle(
  tx: ActorTransaction,
  assignmentId: string,
): Promise<string> {
  return readMine(tx, MINE_SUBMITTED, assignmentId);
}

export type CitationStyleOutcome =
  | { readonly status: "ok"; readonly citationStyle: string }
  | { readonly status: "unauthenticated" }
  | { readonly status: "not_found" };

async function outcomeOf(read: () => Promise<string | null>): Promise<CitationStyleOutcome> {
  try {
    const citationStyle = await read();
    return citationStyle === null ? { status: "not_found" } : { status: "ok", citationStyle };
  } catch (thrown) {
    const code = thrown instanceof Error && "code" in thrown ? thrown.code : undefined;
    if (code === "ZD401") return { status: "unauthenticated" };
    if (code === "ZD403") return { status: "not_found" };
    throw thrown;
  }
}

/** The current style for the caller's assignment; not the caller's assignment is not_found (C-23). */
export function readAssignmentCitationStyle(
  withActor: WithActor,
  token: string,
  assignmentId: string,
): Promise<CitationStyleOutcome> {
  return outcomeOf(() => withActor(token, (tx) => readMine(tx, MINE, assignmentId)));
}

/** readMySubmittedCitationStyle in its own transaction, with the same outcomes. */
export function readAssignmentSubmittedCitationStyle(
  withActor: WithActor,
  token: string,
  assignmentId: string,
): Promise<CitationStyleOutcome> {
  return outcomeOf(() => withActor(token, (tx) => readMySubmittedCitationStyle(tx, assignmentId)));
}

/**
 * The current style for one work, for a teacher or mentor of it. A work the caller may not
 * read and one that is not there are one not_found (C-23). Anything else throws.
 */
export function readWorkCitationStyle(
  withActor: WithActor,
  token: string,
  documentId: string,
): Promise<CitationStyleOutcome> {
  return outcomeOf(() =>
    withWork(withActor, token, documentId, (tx, { id }) => readOfWork(tx, OF_WORK, id)),
  );
}

/** readWorkCitationStyle with the style of the work, frozen by a live submission. */
export function readWorkSubmittedCitationStyle(
  withActor: WithActor,
  token: string,
  documentId: string,
): Promise<CitationStyleOutcome> {
  return outcomeOf(() =>
    withWork(withActor, token, documentId, (tx, { id }) => readOfWork(tx, OF_WORK_SUBMITTED, id)),
  );
}
