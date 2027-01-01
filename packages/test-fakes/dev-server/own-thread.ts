import type { Comment, State, Work } from "./state.ts";

type Block = { id?: string; type?: string; text?: string; children?: Block[] };

function blockText(blocks: readonly Block[], nodeId: unknown): string | undefined {
  for (const block of blocks) {
    if (block.id === nodeId)
      return (block.children ?? [])
        .map(({ type, text }) => (type === "text" ? (text ?? "") : ""))
        .join("");
    const inner = blockText(block.children ?? [], nodeId);
    if (inner !== undefined) return inner;
  }
  return undefined;
}

const decoded = (base64: string) => Buffer.from(base64, "base64").toString("utf8");

/**
 * OC-40, as collaboration.resolve_own_thread: the student resolves a thread
 * when none of its marked quotes stands in its block any more, or when the last
 * comment is the student's own word: a reply to the teacher's comment, or the
 * question the student opened.
 */
export function mayResolveOwn(state: State, work: Work, first: Comment): boolean {
  const last = state.comments.findLast(
    (c) => c.threadId === first.threadId && c.deletedAt === null,
  );
  if (
    last?.authorId === work.studentId &&
    (first.authorId === work.studentId || state.threads.get(first.threadId) === "answered")
  )
    return true;
  const anchors = [first.anchor, ...(state.threadPlaces.get(first.threadId) ?? [])].filter(
    (anchor) => anchor !== null,
  );
  // As read_live_state: the submitted text when there is one, else the live state.
  const json = work.submittedDocument === null ? work.live?.json : decoded(work.submittedDocument);
  if (anchors.length === 0 || json === undefined) return false;
  const { nodes } = JSON.parse(json) as { nodes: Block[] };
  return anchors.every(
    ({ nodeId, quote }) => !(blockText(nodes, nodeId)?.includes(String(quote)) ?? false),
  );
}
