// SRV-9A keeps its existing list. SRV-1511 adds the detail and diff. INT-21 C
// records a restore the way app.record_revision_restore does: against the
// lowest later revision with the same text that has no record yet.
// SRV-ED-VERZIJA-TOCKA names the revision the work is at, as
// app.record_revision_point: one name per revision, the first one stays.
import { blocksOf, diffBlocks, MAX_COMPARE_BLOCKS } from "../../../server/evidence/index.ts";

import { requestKeyOf } from "./request-key.ts";
import type { Context, Handlers } from "./server.ts";
import type { Account, State, Work } from "./state.ts";
import { readerOf, recordOpening } from "./state.ts";

/** An instant on its whole minute (D-24). */
const minuteOf = (iso: string): string => {
  const time = Date.parse(iso);
  return new Date(time - (time % 60_000)).toISOString();
};

function mayRead(state: State, work: Work, account: Account): boolean {
  return (
    account.id === work.studentId ||
    state.mentorships.some(
      (m) =>
        m.assignmentId === work.assignmentId &&
        m.studentId === work.studentId &&
        m.mentorId === account.id,
    )
  );
}

/** The restores recorded per work: revision -> the revision whose text it restored. */
const RESTORES = new WeakMap<object, Map<string, Map<number, number>>>();
function restoresOf(state: State, documentId: string): Map<number, number> {
  const works = RESTORES.get(state) ?? new Map<string, Map<number, number>>();
  RESTORES.set(state, works);
  const restores = works.get(documentId) ?? new Map<number, number>();
  works.set(documentId, restores);
  return restores;
}

/** R-205: the restored paragraphs recorded per work, in the order of the record. */
type RestoredParagraph = { revision: number; blockId: string; restoredFromRevision: number };
const PARAGRAPHS = new WeakMap<object, Map<string, RestoredParagraph[]>>();
function restoredParagraphsOf(state: State, documentId: string): RestoredParagraph[] {
  const works = PARAGRAPHS.get(state) ?? new Map<string, RestoredParagraph[]>();
  PARAGRAPHS.set(state, works);
  const restored = works.get(documentId) ?? [];
  works.set(documentId, restored);
  return restored;
}
/** The content of the one top-level paragraph with this id, or null. */
function paragraphOf(snapshot: string | undefined, blockId: string): string | null {
  if (snapshot === undefined) return null;
  const { nodes } = JSON.parse(Buffer.from(snapshot, "base64").toString("utf8")) as {
    nodes?: { type: string; id?: string; children?: unknown }[];
  };
  const found = (nodes ?? []).filter((n) => n.type === "paragraph" && n.id === blockId);
  return found.length === 1 ? JSON.stringify(found[0]!.children) : null;
}

/** The names of saved points per work: revision -> the student's name for it. */
const POINTS = new WeakMap<object, Map<string, Map<number, string>>>();
function pointsOf(state: State, documentId: string): Map<number, string> {
  const works = POINTS.get(state) ?? new Map<string, Map<number, string>>();
  POINTS.set(state, works);
  const points = works.get(documentId) ?? new Map<number, string>();
  works.set(documentId, points);
  return points;
}

/** ED-POB-54: the student's notes on named versions, per work: revision -> note. */
const NOTES = new WeakMap<object, Map<string, Map<number, string>>>();
function versionNotesOf(state: State, documentId: string): Map<number, string> {
  const works = NOTES.get(state) ?? new Map<string, Map<number, string>>();
  NOTES.set(state, works);
  const notes = works.get(documentId) ?? new Map<number, string>();
  works.set(documentId, notes);
  return notes;
}
/** ED-POB-10: where each person last edited a work: work and person -> the kept place. */
type KeptPlace = { place: { block: string; offset: number }; savedAt: string };
const PLACES = new WeakMap<object, Map<string, KeptPlace>>();
function placesOf(state: State): Map<string, KeptPlace> {
  const places = PLACES.get(state) ?? new Map<string, KeptPlace>();
  PLACES.set(state, places);
  return places;
}
const placeKey = (documentId: string, accountId: string) => JSON.stringify([documentId, accountId]);
/** Whether the versions list shows a name for this revision: cut at the submitted one. */
const isNamed = (state: State, work: Work, revision: number): boolean =>
  pointsOf(state, work.documentId).has(revision) &&
  (work.submittedAt === null || revision <= work.revision);

/** INT-27: when each revision of a work was saved, so the list names every saved point. */
const SAVED_AT = new WeakMap<object, Map<string, Map<number, string>>>();
function savedAtOf(state: State, documentId: string): Map<number, string> {
  const works = SAVED_AT.get(state) ?? new Map<string, Map<number, string>>();
  SAVED_AT.set(state, works);
  const saved = works.get(documentId) ?? new Map<number, string>();
  works.set(documentId, saved);
  return saved;
}

/** Records the instant a revision was saved; the save route calls it next to versionSnapshots. */
export function recordVersionSaved(
  state: State,
  documentId: string,
  revision: number,
  at: string,
): void {
  savedAtOf(state, documentId).set(revision, at);
}

/** Whether the versions list of this work names this revision. */
export function listedRevision(state: State, work: Work, revision: number): boolean {
  return revision === work.revision
    ? revision > 0 && work.lastChangeAt !== null
    : revision < work.revision &&
        work.versionSnapshots.has(revision) &&
        savedAtOf(state, work.documentId).has(revision);
}

type Checkpoint = {
  kind: "checkpoint";
  revision: number;
  savedMinute: string;
  restoredFromRevision?: number;
  name?: string;
};
type Submission = {
  kind: "submission";
  revision: number;
  savedMinute: string;
  afterDeadline: boolean;
};

/** The most versions in one page (WORK_VERSIONS_PAGE_SIZE of the database port). */
const PAGE_SIZE = 200;

function isSent(state: State, work: Work, revision: number): boolean {
  return (
    (work.submittedAt !== null && revision === work.revision) ||
    state.revisionRequests.some(
      (item) =>
        item.documentId === work.documentId &&
        item.response?.kind === "done" &&
        item.response.revision === revision,
    )
  );
}

/** One page of the versions of a work; the fake never hides a name, so both versions are equal. */
const listVersions = ({
  state,
  account,
  params,
  query,
}: Context<"work.versions.get" | "work.versions-second.get">) => {
  if (account === null) return { error: "unauthorized" } as const;
  const work = state.works.find((w) => w.documentId === params.documentId);
  if (work === undefined || readerOf(state, work, account) === null)
    return { error: "not_found" } as const;
  const before = query.beforeRevision === undefined ? null : Number(query.beforeRevision);
  if (before !== null && before < 2) return { error: "invalid_input" } as const;
  const below = (revision: number) => before === null || revision < before;
  const assignment = state.assignments.find((a) => a.id === work.assignmentId);
  const saved = savedAtOf(state, work.documentId);
  const restores = restoresOf(state, work.documentId);
  // INT-27: every saved revision up to the current one is a checkpoint, newest first.
  // The current revision keeps lastChangeAt (seeded works have no snapshots).
  const revisions = new Set<number>();
  if (work.revision > 0 && work.lastChangeAt !== null) revisions.add(work.revision);
  for (const revision of work.versionSnapshots.keys()) {
    if (revision > 0 && revision < work.revision && saved.has(revision)) revisions.add(revision);
  }
  const ordered = [...revisions].filter(below).sort((a, b) => b - a);
  const versions: (Submission | Checkpoint)[] = [];
  let nextBeforeRevision: number | null = null;
  for (const revision of ordered) {
    const submitted =
      work.submittedAt !== null && assignment !== undefined && revision === work.revision;
    if (versions.length + (submitted ? 2 : 1) > PAGE_SIZE) {
      nextBeforeRevision = revision + 1;
      break;
    }
    if (submitted) {
      versions.push({
        kind: "submission" as const,
        revision,
        savedMinute: minuteOf(work.submittedAt!),
        afterDeadline: work.submittedAt! > assignment!.content.dueAt,
      });
    }
    const at = revision === work.revision ? work.lastChangeAt! : saved.get(revision)!;
    const checkpoint: Checkpoint = {
      kind: "checkpoint" as const,
      revision,
      savedMinute: minuteOf(at),
    };
    const restored = restores.get(revision);
    if (restored !== undefined) checkpoint.restoredFromRevision = restored;
    const named = pointsOf(state, work.documentId).get(revision);
    if (named !== undefined) checkpoint.name = named;
    versions.push(checkpoint);
  }
  // A submission at revision 0 or without lastChangeAt still lists itself, as before.
  if (
    work.submittedAt !== null &&
    assignment !== undefined &&
    !revisions.has(work.revision) &&
    below(work.revision)
  ) {
    versions.unshift({
      kind: "submission" as const,
      revision: work.revision,
      savedMinute: minuteOf(work.submittedAt),
      afterDeadline: work.submittedAt > assignment.content.dueAt,
    });
  }
  return { status: 200 as const, body: { versions, nextBeforeRevision } };
};

export const VERSIONS_HANDLERS: Handlers = {
  "work.versions.get": listVersions,
  "work.versions-second.get": listVersions,
  "work.version.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const revision = Number(params.revision);
    const from = query.compareFrom === undefined ? null : Number(query.compareFrom);
    if (
      !Number.isSafeInteger(revision) ||
      (from !== null && (!Number.isSafeInteger(from) || from >= revision))
    ) {
      return { error: "invalid_input" };
    }
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || !mayRead(state, work, account)) return { error: "not_found" };
    if ((from !== null || account.id !== work.studentId) && !isSent(state, work, revision)) {
      return { error: "not_found" };
    }
    const snapshot = work.versionSnapshots.get(revision);
    if (snapshot === undefined) return { error: "not_found" };
    const document = Buffer.from(snapshot, "base64").toString("utf8");
    if (from === null) {
      // PRIKAZ-RADA-SRV-POLJA: only a submitted work says whether this is its submitted text.
      const submitted = work.submittedAt === null ? null : work.submittedDocument;
      return {
        status: 200,
        body:
          submitted === null
            ? { revision, document }
            : { revision, document, sameAsSubmitted: document === submitted },
      };
    }
    const earlier = work.versionSnapshots.get(from);
    if (earlier === undefined || !isSent(state, work, from)) return { error: "not_found" };
    const before = blocksOf(Buffer.from(earlier, "base64").toString("utf8"));
    const after = blocksOf(document);
    if (before === null || after === null) return { error: "unavailable" };
    if (before.length > MAX_COMPARE_BLOCKS || after.length > MAX_COMPARE_BLOCKS) {
      return { error: "invalid_input" };
    }
    return { status: 200, body: { from, to: revision, blocks: diffBlocks(before, after) } };
  },
  "work.restore.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner") {
      return { error: "not_found" };
    }
    const from = body.fromRevision;
    const text = work.versionSnapshots.get(from);
    const restores = restoresOf(state, work.documentId);
    const later = [...work.versionSnapshots.entries()]
      .filter(([revision, snapshot]) => revision > from && snapshot === text)
      .map(([revision]) => revision)
      .sort((a, b) => a - b);
    const open = text === undefined ? undefined : later.find((revision) => !restores.has(revision));
    if (open !== undefined) {
      restores.set(open, from);
      return { status: 200, body: { outcome: "recorded", revision: open } };
    }
    const already = [...restores.entries()]
      .filter(([, restored]) => text !== undefined && restored === from)
      .map(([revision]) => revision);
    return already.length === 0
      ? { status: 200, body: { outcome: "no_matching_revision" } }
      : { status: 200, body: { outcome: "already_recorded", revision: Math.max(...already) } };
  },
  // R-205, as app.record_paragraph_restore. The fake signs every receipt at once.
  "work.paragraph-restores.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const { fromRevision, revision, blockId } = body;
    if (revision <= fromRevision) return { error: "invalid_input" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner") {
      return { error: "not_found" };
    }
    const text = paragraphOf(work.versionSnapshots.get(fromRevision), blockId);
    const before = work.versionSnapshots.get(revision - 1);
    const restored = restoredParagraphsOf(state, work.documentId);
    const known = restored.find((r) => r.revision === revision && r.blockId === blockId);
    if (
      text === null ||
      text !== paragraphOf(work.versionSnapshots.get(revision), blockId) ||
      before === undefined ||
      Buffer.from(before, "base64").toString("utf8").includes(blockId) ||
      (known !== undefined && known.restoredFromRevision !== fromRevision)
    ) {
      return { status: 200, body: { outcome: "no_matching_revision" } };
    }
    if (known !== undefined)
      return { status: 200, body: { outcome: "already_recorded", revision } };
    restored.push({ revision, blockId, restoredFromRevision: fromRevision });
    return { status: 200, body: { outcome: "recorded", revision } };
  },
  // The fake keeps no segment per revision (as restores of evidence.replay.post), so the list is empty.
  "work.paragraph-restores.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) === null) return { error: "not_found" };
    return { status: 200, body: { restores: [] } };
  },
  "work.checkpoints.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner") {
      return { error: "not_found" };
    }
    // ARH-S9b: a repeated request answers as the first did, with the revision it named.
    const key = requestKeyOf(state, account.id, "work.checkpoints.post", body.requestKey, [
      work.documentId,
      body.name,
    ]);
    if (key.use === "other") return { error: "invalid_input" };
    if (key.outcomeId !== null) {
      const [outcome, revision] = key.outcomeId.split(" ");
      return {
        status: 200,
        body: {
          outcome: outcome === "saved" ? ("saved" as const) : ("already_saved" as const),
          revision: Number(revision),
        },
      };
    }
    // Nothing is kept yet, so the key stays free.
    if (work.revision < 1) return { status: 200, body: { outcome: "no_saved_revision" } };
    const points = pointsOf(state, work.documentId);
    const outcome = points.has(work.revision) ? ("already_saved" as const) : ("saved" as const);
    if (outcome === "saved") points.set(work.revision, body.name);
    key.remember(`${outcome} ${work.revision}`);
    return { status: 200, body: { outcome, revision: work.revision } };
  },
  // R-13-SRV, as app.read_replay_moments. The fake keeps no declaration, so that list is always empty.
  "work.replay-moments.get": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    const reader = readerOf(state, work, account);
    if (work === undefined || reader === null) return { error: "not_found" };
    if (reader === "teacher") {
      const { documentId } = work;
      const entry = { documentId, readerId: account.id, role: reader, surface: "replay" } as const;
      recordOpening(state, entry, now);
    }
    const saved = [...savedAtOf(state, work.documentId)];
    const comments = state.comments
      .filter((c) => c.documentId === work.documentId && c.deletedAt === null)
      .map(({ threadId, id, revision, at }) => {
        const window = Date.parse(at) - (Date.parse(at) % 300_000);
        const before = saved.filter(([, time]) => Date.parse(time) <= window).map(([r]) => r);
        const place = Math.max(0, revision ?? 0, ...before);
        const shown = work.submittedAt === null ? place : Math.min(place, work.revision);
        return { threadId, commentId: id, revision: shown };
      });
    return { status: 200, body: { comments, declarations: [] } };
  },
  // R-203, as app.read_work_record_state. The fake checks a submitted record at once and finds it whole.
  "work.record-state.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    const name = work.submittedAt === null ? "not_submitted" : "complete";
    return { status: 200, body: { state: name, affected: null } };
  },
  // R-155, as app.work_rules_at_start. The fake binds no assignment to a version of the faculty rules.
  "work.rules-at-start.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    const assignment = state.assignments.find((a) => a.id === work?.assignmentId);
    if (work === undefined || assignment === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    const evidenceProfile = assignment.profileAtStart ?? assignment.content.evidenceProfile;
    return {
      status: 200,
      body: { documentId: work.documentId, rulesVersion: null, evidenceProfile },
    };
  },
  // ED-POB-54: only the owner reads and writes, as collaboration.list_version_notes and set_version_note.
  "work.version-notes.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || work.studentId !== account.id) return { error: "not_found" };
    const before = query.beforeRevision === undefined ? Infinity : Number(query.beforeRevision);
    const notes = [...versionNotesOf(state, work.documentId)]
      .filter(([revision]) => revision < before && isNamed(state, work, revision))
      .sort(([a], [b]) => b - a)
      .map(([revision, note]) => ({ revision, note }));
    const page = notes.slice(0, 200);
    const next = notes.length > page.length ? page[page.length - 1]!.revision : null;
    return { status: 200, body: { notes: page, nextBeforeRevision: next } };
  },
  "work.version-note.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    const revision = Number(params.revision);
    if (work === undefined || work.studentId !== account.id) return { error: "not_found" };
    if (body.note !== null && !isNamed(state, work, revision)) return { error: "not_found" };
    if (body.note !== null && body.note.normalize("NFC") !== body.note) {
      return { error: "invalid_input" };
    }
    const notes = versionNotesOf(state, work.documentId);
    if (body.note === null) notes.delete(revision);
    else notes.set(revision, body.note);
    return { status: 200, body: { revision, note: body.note } };
  },
  // ED-POB-10: everyone keeps an own place, as collaboration.get_editing_place and set_editing_place.
  "work.editing-place.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || work.studentId !== account.id) return { error: "not_found" };
    const kept = placesOf(state).get(placeKey(work.documentId, account.id));
    return { status: 200, body: kept ?? { place: null, savedAt: null } };
  },
  "work.editing-place.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || work.studentId !== account.id) return { error: "not_found" };
    const key = placeKey(work.documentId, account.id);
    if (body.place === null) {
      placesOf(state).delete(key);
      return { status: 200, body: { place: null, savedAt: null } };
    }
    const kept = { place: body.place, savedAt: new Date().toISOString() };
    placesOf(state).set(key, kept);
    return { status: 200, body: kept };
  },
  // SRV-2004: the owner and the teacher get the same difference; only the teacher is held to sent revisions.
  "work.compare.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const from = Number(query.from);
    const to = Number(query.to);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || from >= to) {
      return { error: "invalid_input" };
    }
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || !mayRead(state, work, account)) return { error: "not_found" };
    if (account.id !== work.studentId && !(isSent(state, work, from) && isSent(state, work, to))) {
      return { error: "not_found" };
    }
    const earlier = work.versionSnapshots.get(from);
    const later = work.versionSnapshots.get(to);
    if (earlier === undefined || later === undefined) return { error: "not_found" };
    const before = blocksOf(Buffer.from(earlier, "base64").toString("utf8"));
    const after = blocksOf(Buffer.from(later, "base64").toString("utf8"));
    if (before === null || after === null) return { error: "unavailable" };
    if (before.length > MAX_COMPARE_BLOCKS || after.length > MAX_COMPARE_BLOCKS) {
      return { error: "unavailable" };
    }
    return { status: 200, body: { from, to, blocks: diffBlocks(before, after) } };
  },
};
