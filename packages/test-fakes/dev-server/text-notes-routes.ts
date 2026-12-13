// SRV-PREDANO-5 in the dev fake: notes beside a passage of a submitted
// revision, beside the private notes of SRV-PREDANO-1. Only a teacher of the
// work reads and writes, and only their own; a new note needs the work to be
// submitted at that revision. A change carries the rev last read (409). The
// student of the work reads only the confirmed notes of a feedback kind. The
// quote is not checked against the text here (the real server does); invented
// data only.
import { TEXT_NOTES_PER_REVISION } from "../../../server/contracts/index.ts";

import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";
import { taughtWork } from "./teacher-routes.ts";

type Anchor = {
  nodeId: string;
  quote: string;
  prefix: string;
  suffix: string;
  startHint: number;
  endHint: number;
};
type Kind = "personal" | "must" | "sugg" | "praise";
type NoteState = "draft" | "confirmed";
type Note = {
  id: string;
  authorId: string;
  documentId: string;
  revision: number;
  kind: Kind;
  state: NoteState;
  anchor: Anchor;
  text: string;
  rev: number;
  createdAt: string;
  updatedAt: string;
};

/** Per state: every note, in the order written. */
const NOTES = new WeakMap<State, Note[]>();
/** Per state: how many notes were ever written, for ids that stay in order. */
const WRITTEN = new WeakMap<State, number>();

function notesOf(state: State): Note[] {
  if (!NOTES.has(state)) NOTES.set(state, []);
  return NOTES.get(state)!;
}

const shown = ({ authorId: _author, documentId: _document, ...note }: Note) => note;

export const TEXT_NOTE_HANDLERS: Handlers = {
  "teacher.text-notes.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    const revision = Number(params.revision);
    if (!Number.isSafeInteger(revision) || revision < 1) return { error: "invalid_input" };
    const notes = notesOf(state).filter(
      (n) =>
        n.authorId === account.id && n.documentId === params.documentId && n.revision === revision,
    );
    return { status: 200, body: { notes: notes.map(shown) } };
  },
  "teacher.text-notes.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    const revision = Number(params.revision);
    if (!Number.isSafeInteger(revision) || revision < 1) return { error: "invalid_input" };
    const work = state.works.find((w) => w.documentId === params.documentId)!;
    if (work.state !== "submitted" || work.revision !== revision) return { error: "not_found" };
    const input = body as { kind: Kind; state: NoteState; anchor: Anchor; text: string };
    const all = notesOf(state);
    const mine = all.filter(
      (n) =>
        n.authorId === account.id && n.documentId === params.documentId && n.revision === revision,
    );
    if (mine.length >= TEXT_NOTES_PER_REVISION) return { error: "invalid_input" };
    const written = (WRITTEN.get(state) ?? 0) + 1;
    WRITTEN.set(state, written);
    const at = now.toISOString();
    const note: Note = {
      id: `7e470000-0000-4000-8000-${String(written).padStart(12, "0")}`,
      authorId: account.id,
      documentId: params.documentId,
      revision,
      kind: input.kind,
      state: input.state,
      anchor: { ...input.anchor, nodeId: input.anchor.nodeId.toLowerCase() },
      text: input.text,
      rev: 1,
      createdAt: at,
      updatedAt: at,
    };
    all.push(note);
    return { status: 201, body: shown(note) };
  },
  "teacher.text-note.patch": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    const note = notesOf(state).find(
      (n) =>
        n.id === params.noteId.toLowerCase() &&
        n.authorId === account.id &&
        n.documentId === params.documentId,
    );
    if (note === undefined) return { error: "not_found" };
    const change = body as { rev: number; kind?: Kind; state?: NoteState; text?: string };
    if (change.rev !== note.rev) return { error: "conflict" };
    note.kind = change.kind ?? note.kind;
    note.state = change.state ?? note.state;
    note.text = change.text ?? note.text;
    note.rev += 1;
    note.updatedAt = now.toISOString();
    return { status: 200, body: shown(note) };
  },
  "teacher.text-note.delete": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    const all = notesOf(state);
    const at = all.findIndex(
      (n) =>
        n.id === params.noteId.toLowerCase() &&
        n.authorId === account.id &&
        n.documentId === params.documentId,
    );
    if (at < 0) return { error: "not_found" };
    all.splice(at, 1);
    return { status: 204 };
  },
  "student.text-notes.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || work.studentId !== account.id) return { error: "not_found" };
    const revision = Number(params.revision);
    if (!Number.isSafeInteger(revision) || revision < 1) return { error: "invalid_input" };
    const notes = notesOf(state)
      .filter(
        (n) =>
          n.documentId === params.documentId &&
          n.revision === revision &&
          n.kind !== "personal" &&
          n.state === "confirmed",
      )
      .map(({ id, kind, anchor, text, updatedAt }) => ({
        id,
        kind: kind as Exclude<Kind, "personal">,
        anchor,
        text,
        updatedAt,
      }));
    return { status: 200, body: { notes } };
  },
};
