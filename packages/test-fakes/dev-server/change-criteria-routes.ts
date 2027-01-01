// The fake links between the changes of two versions and the rubric's criteria
// (OC-60, docs/contracts/change-criteria-v1.md): only the teacher of the work,
// only her own links, for exactly the pair and the latest rubric version.
import { latestRubricIds } from "./assignment-rubric-routes.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";
import { taughtWork } from "./teacher-routes.ts";
import { listedRevision } from "./versions-routes.ts";

const MAX = 1000;
const LINKS = new WeakMap<object, Map<string, Map<string, string>>>();

type Pair = { fromRevision: number; toRevision: number };

/** The rubric in force and the key of the links, or the refusal the database gives. */
function pairOf(
  state: State,
  account: Parameters<typeof taughtWork>[1],
  documentId: string,
  { fromRevision, toRevision }: Pair,
) {
  if (account === null) return { error: "unauthorized" } as const;
  const work = state.works.find((item) => item.documentId === documentId);
  if (work === undefined || !taughtWork(state, account, documentId)) {
    return { error: "not_found" } as const;
  }
  if (fromRevision >= toRevision) return { error: "invalid_input" } as const;
  if (![fromRevision, toRevision].every((revision) => listedRevision(state, work, revision))) {
    return { error: "not_found" } as const;
  }
  const { version, ids } = latestRubricIds(state, work.assignmentId);
  const all = LINKS.get(state) ?? new Map<string, Map<string, string>>();
  LINKS.set(state, all);
  const key = JSON.stringify([account.id, documentId, fromRevision, toRevision, version]);
  const links = all.get(key) ?? new Map<string, string>();
  all.set(key, links);
  return { version, ids, links };
}

export const CHANGE_CRITERIA_HANDLERS = {
  "teacher.change-criteria.get": ({ state, account, params: { documentId }, query }) => {
    const pair = {
      fromRevision: Number(query.fromRevision),
      toRevision: Number(query.toRevision),
    };
    const found = pairOf(state, account, documentId, pair);
    if ("error" in found) return found;
    const links = [...found.links]
      .map(([blockId, criterionId]) => ({ blockId, criterionId }))
      .sort((a, b) => (a.blockId < b.blockId ? -1 : 1));
    return { status: 200, body: { documentId, ...pair, rubricVersion: found.version, links } };
  },
  "teacher.change-criterion.put": ({ state, account, params: { documentId }, body }) => {
    const found = pairOf(state, account, documentId, body);
    if ("error" in found) return found;
    const { version, ids, links } = found;
    const { blockId, criterionId } = body;
    if (criterionId === null) links.delete(blockId);
    else if (!ids.includes(criterionId)) return { error: "not_found" };
    else if (!links.has(blockId) && links.size >= MAX) return { error: "invalid_input" };
    else links.set(blockId, criterionId);
    return { status: 200, body: { ...body, rubricVersion: version } };
  },
} satisfies Handlers;
