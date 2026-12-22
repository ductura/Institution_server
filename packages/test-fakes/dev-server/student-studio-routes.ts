// STUDIO-UGR-S7: in-memory counterpart of collaboration.student_studio
// (docs/contracts/student-studio-v1.md). Only the work's student reads and
// writes her own notebook; anyone else gets the 404 of an unknown work.
import { STUDIO_STATE_BYTES } from "../../../server/contracts/index.ts";

import { owned } from "./mentorship-follow-routes.ts";
import type { Handlers } from "./server.ts";
import { fakeJournalScope, type State } from "./state.ts";

type Snapshot = { revision: number; state: string; scope: string };
const notebooks = new WeakMap<State, Map<string, Snapshot>>();

function read(state: State, scope: string, documentId: string): Snapshot {
  return notebooks.get(state)?.get(`${scope}:${documentId}`) ?? { revision: 0, state: "{}", scope };
}

// The rule of the real server, in short: a JSON object of at most 256 KiB in
// UTF-8 with no base64 data: URL anywhere (voice and images have their lane).
function validState(state: string): boolean {
  if (Buffer.byteLength(state) > STUDIO_STATE_BYTES) return false;
  let value: unknown;
  try {
    value = JSON.parse(state);
  } catch {
    return false;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const plain = JSON.stringify(value).toLowerCase();
  const data = plain.indexOf("data:");
  return data < 0 || !plain.includes(";base64,", data + 5);
}

export const STUDENT_STUDIO_HANDLERS: Handlers = {
  "student.studio.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (owned(state, account.id, params.documentId) === null) return { error: "not_found" };
    return { status: 200, body: read(state, fakeJournalScope(account.id), params.documentId) };
  },
  "student.studio.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (owned(state, account.id, params.documentId) === null) return { error: "not_found" };
    const change = body as Snapshot;
    if (!validState(change.state)) return { error: "invalid_input" };
    const scope = fakeJournalScope(account.id);
    const current = read(state, scope, params.documentId);
    if (change.scope !== scope || change.revision !== current.revision) {
      return { error: "conflict" };
    }
    const saved = { revision: current.revision + 1, state: change.state, scope };
    if (!notebooks.has(state)) notebooks.set(state, new Map());
    notebooks.get(state)!.set(`${scope}:${params.documentId}`, saved);
    return { status: 200, body: saved };
  },
};
