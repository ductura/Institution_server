// SRV-PREDANO-1 in the dev fake: the mentor's private notes beside a paragraph,
// one per teacher, work and paragraph. Only a teacher of the work reads and
// writes, and only their own; everyone else reads 404, as the database answers.
// The notes live beside the state (as the working criteria), never in a view of
// the work. Invented data only.
import { PRIVATE_NOTES_PER_WORK } from "../../../server/contracts/index.ts";

import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";
import { taughtWork } from "./teacher-routes.ts";

type Note = { paragraphId: string; text: string; updatedAt: string };
/** Per state: teacher id and work id to the notes by paragraph, in the order last set. */
const NOTES = new WeakMap<State, Map<string, Map<string, Note>>>();

function notesOf(state: State, teacherId: string, documentId: string): Map<string, Note> {
  if (!NOTES.has(state)) NOTES.set(state, new Map());
  const all = NOTES.get(state)!;
  const key = `${teacherId}:${documentId}`;
  if (!all.has(key)) all.set(key, new Map());
  return all.get(key)!;
}

export const PRIVATE_NOTE_HANDLERS: Handlers = {
  "teacher.private-notes.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    return {
      status: 200,
      body: { notes: [...notesOf(state, account.id, params.documentId).values()] },
    };
  },
  "teacher.private-notes.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    const notes = notesOf(state, account.id, params.documentId);
    const { paragraphId, text } = body as { paragraphId: string; text: string | null };
    if (text === null) {
      notes.delete(paragraphId);
      return { status: 200, body: { paragraphId, text: null, updatedAt: null } };
    }
    if (!notes.has(paragraphId) && notes.size >= PRIVATE_NOTES_PER_WORK) {
      return { error: "invalid_input" };
    }
    const note = { paragraphId, text, updatedAt: now.toISOString() };
    // Delete first, so the map keeps the order of the last change, as the database lists them.
    notes.delete(paragraphId);
    notes.set(paragraphId, note);
    return { status: 200, body: note };
  },
};
