import type { Handlers } from "./server.ts";
import { sourceKey } from "./source-notebook-routes.ts";
import { readerOf } from "./state.ts";

/** R-8: the fake asks no catalogue. A source with a DOI is found, any other only weakly. */
export const SOURCE_CHECK_HANDLERS = {
  "work.source-checks.post": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const key = sourceKey(state, account, params.documentId, params.sourceId);
    if (key === undefined) return { error: "not_found" };
    const source = [...state.workSources, ...state.extendedSources].find(
      (s) => `${s.assignmentId}:${s.studentId}:${s.id}` === key,
    );
    const identified = source !== undefined && "doi" in source.record && !!source.record.doi;
    if (source?.record.type === "web" && !identified) return { error: "invalid_input" };
    const [assignmentId, studentId] = key.split(":");
    const work = `${assignmentId}:${studentId}`;
    const earlier = state.sourceChecks.get(work) ?? [];
    if (
      earlier.length >= 2000 ||
      earlier.filter(({ sourceId }) => sourceId === params.sourceId).length >= 50
    ) {
      return { error: "invalid_input" };
    }
    const check = {
      sourceId: params.sourceId,
      checkedAt: new Date().toISOString(),
      outcome: identified ? ("found" as const) : ("weak" as const),
      retraction: null,
    };
    state.sourceChecks.set(work, [...earlier, check]);
    return { status: 201, body: check };
  },
  "work.source-checks.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null) {
      return { error: "not_found" };
    }
    const checks = state.sourceChecks.get(`${work.assignmentId}:${work.studentId}`) ?? [];
    return { status: 200, body: { documentId: params.documentId, checks } };
  },
} satisfies Partial<Handlers>;
