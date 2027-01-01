// The mentor's own notes on a work on the dev fake server
// (ED-CIJELI-SRV-PRIVATNE-BILJESKE, D-130). The real rules, the 500 bound and
// the refusals are create/list/delete_teacher_note in PostgreSQL. This fake
// keeps the same separation: a note is its author's alone, only a teacher of
// the work writes and lists, and every other caller gets 404.
//
// SRV-BILJESKE-RAD: a note may also stand on a paragraph (paragraphId) or a
// comment thread (threadId), at most one place. The fake keeps no comments,
// so it does not check that the thread is one of the work (the RPC does).
//
// R-3: or on one step of the replay (step.eventId). As the RPC, the fake does
// not check that the work has the step.
import type { Operations } from "../../contracts/index.ts";

import type { Handlers } from "./server.ts";
import { readerOf, type State } from "./state.ts";

type Note = {
  readonly id: string;
  readonly text: string;
  readonly anchor: Operations["work.teacher-notes.post"]["body"]["anchor"];
  readonly paragraphId: string | null;
  readonly threadId: string | null;
  readonly eventId: string | null;
  readonly createdAt: string;
  readonly authorId: string;
  readonly documentId: string;
};

const NOTES = new WeakMap<State, Note[]>();
const COUNTERS = new WeakMap<State, number>();

const notesOf = (state: State) => {
  let all = NOTES.get(state);
  if (all === undefined) NOTES.set(state, (all = []));
  return all;
};

/** Fixed and in order, so a scenario can address what an earlier step wrote. */
function nextId(state: State): string {
  const n = (COUNTERS.get(state) ?? 0) + 1;
  COUNTERS.set(state, n);
  return `d1300000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

export const TEACHER_NOTES_HANDLERS: Handlers = {
  "work.teacher-notes.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    const notes = notesOf(state)
      .filter((n) => n.authorId === account.id && n.documentId === params.documentId)
      .map(({ id, text, anchor, paragraphId, threadId, eventId, createdAt }) => ({
        id,
        text,
        anchor,
        paragraphId,
        threadId,
        ...(eventId === null ? {} : { step: { eventId } }),
        createdAt,
      }));
    return { status: 200, body: { notes } };
  },
  "work.teacher-notes.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    const notes = notesOf(state);
    const own = notes.filter((n) => n.authorId === account.id && n.documentId === work!.documentId);
    const paragraphId = body.paragraphId?.toLowerCase() ?? null;
    const threadId = body.threadId?.toLowerCase() ?? null;
    const eventId = body.step?.eventId ?? null;
    const places = [body.anchor, paragraphId, threadId, eventId].filter((p) => p !== null).length;
    if (body.text.trim() === "" || places > 1 || own.length >= 500) {
      return { error: "invalid_input" };
    }
    const note: Note = {
      id: nextId(state),
      text: body.text,
      anchor: body.anchor === null ? null : { ...body.anchor },
      paragraphId,
      threadId,
      eventId,
      createdAt: now.toISOString(),
      authorId: account.id,
      documentId: work!.documentId,
    };
    notes.push(note);
    return { status: 201, body: { id: note.id, createdAt: note.createdAt } };
  },
  "teacher.note.delete": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const notes = notesOf(state);
    const at = notes.findIndex(
      (n) => n.id === params.noteId.toLowerCase() && n.authorId === account.id,
    );
    if (at === -1) return { error: "not_found" };
    const work = state.works.find((w) => w.documentId === notes[at]!.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    notes.splice(at, 1);
    return { status: 204 };
  },
};
