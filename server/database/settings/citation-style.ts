import type { ActorTransaction, WithActor } from "../index.ts";

// ARH-E5: the one reader of which citation style holds (20261227600000). The
// database resolves it: a submitted work keeps the style it was submitted
// under, any other follows the assignment's frozen template, then citation.style
// of the institution, fpzg when none is set.
const MINE = "SELECT app.my_citation_style($1::uuid) AS style";
const OF_WORK = "SELECT app.work_citation_style($1) AS style";

/** The style of the caller's own work on the assignment; the caller must be its student. */
export async function readMyCitationStyle(
  tx: ActorTransaction,
  assignmentId: string,
): Promise<string> {
  const { rows } = await tx.query<{ style: unknown }>(MINE, [assignmentId]);
  const style = rows[0]?.style;
  if (typeof style !== "string") throw new Error("app.my_citation_style gave no style");
  return style;
}

export type CitationStyleOutcome =
  | { readonly status: "ok"; readonly citationStyle: string }
  | { readonly status: "unauthenticated" }
  | { readonly status: "not_found" };

async function outcomeOf(
  withActor: WithActor,
  token: string,
  read: (tx: ActorTransaction) => Promise<string | null>,
): Promise<CitationStyleOutcome> {
  try {
    const citationStyle = await withActor(token, read);
    return citationStyle === null ? { status: "not_found" } : { status: "ok", citationStyle };
  } catch (thrown) {
    const code = thrown instanceof Error && "code" in thrown ? thrown.code : undefined;
    if (code === "ZD401") return { status: "unauthenticated" };
    if (code === "ZD403") return { status: "not_found" };
    throw thrown;
  }
}

/** readMyCitationStyle in its own transaction; not the caller's assignment is not_found (C-23). */
export function readAssignmentCitationStyle(
  withActor: WithActor,
  token: string,
  assignmentId: string,
): Promise<CitationStyleOutcome> {
  return outcomeOf(withActor, token, (tx) => readMyCitationStyle(tx, assignmentId));
}

/**
 * The style of one work for a teacher or mentor of it. A work the caller may not
 * read and one that is not there are one not_found (C-23). Anything else throws.
 */
export function readWorkCitationStyle(
  withActor: WithActor,
  token: string,
  documentId: string,
): Promise<CitationStyleOutcome> {
  return outcomeOf(withActor, token, async (tx) => {
    const { rows } = await tx.query<{ style: unknown }>(OF_WORK, [documentId]);
    const style = rows[0]?.style;
    if (style !== null && typeof style !== "string") {
      throw new Error("app.work_citation_style gave no style");
    }
    return style;
  });
}
