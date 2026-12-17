import { STUDIO_STATE_BYTES } from "../../../server/contracts/index.ts";

import type { Handlers } from "./server.ts";
import { fakeJournalScope, type State } from "./state.ts";
import { taughtWork } from "./teacher-routes.ts";

type Snapshot = { revision: number; state: string; scope: string };
const studios = new WeakMap<State, Map<string, Snapshot>>();

function read(state: State, scope: string, documentId: string): Snapshot {
  return studios.get(state)?.get(`${scope}:${documentId}`) ?? { revision: 0, state: "{}", scope };
}

function validState(state: string): boolean {
  if (Buffer.byteLength(state) > STUDIO_STATE_BYTES) return false;
  try {
    const value: unknown = JSON.parse(state);
    return value !== null && typeof value === "object" && !Array.isArray(value);
  } catch {
    return false;
  }
}

export const TEACHER_STUDIO_HANDLERS: Handlers = {
  "teacher.studio.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    return { status: 200, body: read(state, fakeJournalScope(account.id), params.documentId) };
  },
  "teacher.studio.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    const change = body as Snapshot;
    if (!validState(change.state)) return { error: "invalid_input" };
    const scope = fakeJournalScope(account.id);
    const current = read(state, scope, params.documentId);
    if (change.scope !== scope || change.revision !== current.revision) {
      return { error: "conflict" };
    }
    const saved = { revision: current.revision + 1, state: change.state, scope };
    if (!studios.has(state)) studios.set(state, new Map());
    studios.get(state)!.set(`${scope}:${params.documentId}`, saved);
    return { status: 200, body: saved };
  },
};
