// R-98. An offline check of an already authorized snapshot. No reader,
// timestamp, contents, access decision or revision is inferred from an opening.
type Scope = { institutionId: string; documentId: string };
type Opening = Scope & { assignmentId: string; ownerId: string };
type Reference = Scope & { revision: number; contentHash: string };
type Snapshot = {
  head: Reference & { assignmentId: string; principalId: string };
  revisions: readonly Reference[];
  requests: readonly (Reference & { assignmentId: string })[];
};
const sameWork = (a: Scope, b: Scope) =>
  a.institutionId === b.institutionId && a.documentId === b.documentId;
const valid = (row: Reference) =>
  Number.isSafeInteger(row.revision) &&
  row.revision >= 0 &&
  /^[0-9a-f]{64}$/u.test(row.contentHash);

/** Only a complete retained snapshot can establish a missing revision. */
export function compareWorkRecords(
  opening: Opening | null,
  snapshot:
    { kind: "complete"; records: Snapshot } | { kind: "unavailable" | "partial" | "erased" },
) {
  const unknown = {
    scope: "unprovable",
    openedRevision: "unprovable",
    references: "unprovable",
  } as const;
  if (snapshot.kind !== "complete") return unknown;
  const { head, revisions, requests } = snapshot.records;
  if (
    !head.institutionId ||
    !head.documentId ||
    !head.assignmentId ||
    !head.principalId ||
    revisions.some((row) => !sameWork(row, head)) ||
    requests.some((row) => !sameWork(row, head) || row.assignmentId !== head.assignmentId)
  )
    return unknown;

  // The holder may have changed. The current assignment and current rights
  // cannot decide whether a historical opening was allowed.
  const scope =
    opening &&
    sameWork(opening, head) &&
    opening.assignmentId === head.assignmentId &&
    opening.ownerId === head.principalId
      ? "same_work"
      : "unprovable";
  const fault = { scope, openedRevision: "unprovable", references: "system_fault" } as const;
  const hashes = new Map<number, string>();
  for (const row of revisions) {
    if (!valid(row) || hashes.has(row.revision) || row.revision > head.revision) return fault;
    hashes.set(row.revision, row.contentHash);
  }
  if (requests.some((request) => request.revision === 0)) return fault;
  for (const ref of [head, ...requests]) {
    if (!valid(ref) || hashes.get(ref.revision) !== ref.contentHash) return fault;
  }
  return { scope, openedRevision: "unprovable", references: "matched" } as const;
}
