// The composition of a work by kind of origin on the dev fake server
// (work.origin-composition.get, SRV-0910): the owner and the readers of the
// work (readerOf) read the same invented shares, anyone else reads 404. The
// real rules are app.work_origin_composition; the fake records nothing.
// work.origin-segments.get (SRV-KARTA-RASPON) answers invented ranges of one
// invented revision in the same way: the revision asked below it is none.
// work.origin-segments.post (SRV-KARTA-RASPON-RUTA) lets only the owner record
// the ranges of a revision, once (a second time is 409, an empty range 422);
// the read then answers the latest recorded revision at or below the one asked,
// the invented ranges while nothing is recorded.
// PODRIJETLO-LEKTA-SRV: the write may carry the Lekta changes of the revision
// (lektaEdits; end below start, nothing replaced by nothing or two changes of a
// block that overlap are 422), and the read answers those of the revision it
// answers, none for the invented ranges.
// NF-ORIG-SEDMA-VRSTA: work.origin-changes.post lets only the owner record a
// change (unknown_input too, never pasted_known) and
// work.origin-change-explanation.post explain a recorded paste; the shares are
// then computed from the invented changes and the recorded ones, per fake
// state. work.origin-composition-second.get answers the seven kinds; the six
// of work.origin-composition.get count unknown_input as pasted_unknown, as
// app.origin_composition_of does.
// ED-POB-37: a range with `note` is recorded and answered as by a server that has
// the ranges of notes turned on; without one every answer is as before.
// ORIG-UPIS: work.origin-shares.get answers the shares of the same ranges. The
// invented ranges cover their revision whole; for recorded ones the fake holds no
// text, so the length is unknown_length, as on the server without the text.
import { randomUUID } from "node:crypto";

import { analyticsShown } from "./course-analytics-routes.ts";
import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import { readerOf, type State } from "./state.ts";

/**
 * The invented shares the fake answers, in the order of the closed list, with
 * the characters and changes of each kind (NF-NAS-6-SRV): every percent is
 * round(100 * characters / basis.characters, 1).
 */
export const FAKE_ORIGIN_SHARES = [
  { kind: "typed", percent: 70, characters: 700, changes: 50 },
  { kind: "assistant_inserted", percent: 10, characters: 100, changes: 2 },
  { kind: "assistant_match", percent: 0, characters: 0, changes: 0 },
  { kind: "imported_file", percent: 10, characters: 100, changes: 1 },
  { kind: "pasted_known", percent: 5, characters: 50, changes: 2 },
  { kind: "pasted_unknown", percent: 5, characters: 50, changes: 1 },
] as const;

/** The seven kinds of the second composition, unknown_input last. */
export const FAKE_ORIGIN_KINDS_WITH_UNKNOWN = [
  ...FAKE_ORIGIN_SHARES.map((share) => share.kind),
  "unknown_input",
] as const;
export type FakeOriginKind = (typeof FAKE_ORIGIN_KINDS_WITH_UNKNOWN)[number];
type FakeShare = { kind: FakeOriginKind; percent: number; characters: number; changes: number };

type Change = { id: string; documentId: string; kind: FakeOriginKind; characters: number };
const CHANGES = new WeakMap<object, Change[]>();

/**
 * The shares of a work over the seven kinds: the invented changes (none of
 * unknown_input) and those recorded on this fake state; with `six`,
 * unknown_input is counted as pasted_unknown.
 */
export function fakeOriginShares(state: State, documentId: string, six: boolean): FakeShare[] {
  const kinds: readonly FakeOriginKind[] = six
    ? FAKE_ORIGIN_SHARES.map((share) => share.kind)
    : FAKE_ORIGIN_KINDS_WITH_UNKNOWN;
  const totals = new Map<FakeOriginKind, { characters: number; changes: number }>(
    kinds.map((kind) => [kind, { characters: 0, changes: 0 }]),
  );
  const add = (kind: FakeOriginKind, characters: number, changes: number) => {
    const into = totals.get(six && kind === "unknown_input" ? "pasted_unknown" : kind)!;
    into.characters += characters;
    into.changes += changes;
  };
  for (const share of FAKE_ORIGIN_SHARES) add(share.kind, share.characters, share.changes);
  for (const change of CHANGES.get(state) ?? []) {
    if (change.documentId === documentId) add(change.kind, change.characters, 1);
  }
  const basis = [...totals.values()].reduce((sum, total) => sum + total.characters, 0);
  return kinds.map((kind) => {
    const total = totals.get(kind)!;
    const percent = basis === 0 ? 0 : Math.round((1000 * total.characters) / basis) / 10;
    return { kind, percent, ...total };
  });
}

function basisOf(shares: readonly FakeShare[]) {
  return {
    characters: shares.reduce((sum, share) => sum + share.characters, 0),
    changes: shares.reduce((sum, share) => sum + share.changes, 0),
  };
}

/** The basis of the invented shares: all their changes. */
export const FAKE_ORIGIN_BASIS = {
  characters: FAKE_ORIGIN_SHARES.reduce((sum, share) => sum + share.characters, 0),
  changes: FAKE_ORIGIN_SHARES.reduce((sum, share) => sum + share.changes, 0),
};

/** The invented revision the fake's ranges belong to. */
export const FAKE_ORIGIN_SEGMENTS_REVISION = 3;
const BLOCK_A = "1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51";
const BLOCK_B = "2c1d0e9f-8a7b-4c6d-9e5f-1a2b3c4d5e62";

/** Invented ranges of two blocks; the assistant match carries its segmentRef. */
export const FAKE_ORIGIN_SEGMENTS = [
  { blockId: BLOCK_A, start: 0, end: 64, kind: "typed", segmentRef: null },
  { blockId: BLOCK_A, start: 64, end: 140, kind: "assistant_match", segmentRef: "odlomak-1" },
  { blockId: BLOCK_B, start: 0, end: 30, kind: "pasted_known", segmentRef: null },
  { blockId: BLOCK_B, start: 30, end: 90, kind: "imported_file", segmentRef: null },
  { blockId: BLOCK_B, start: 90, end: 120, kind: "assistant_inserted", segmentRef: null },
  { blockId: BLOCK_B, start: 120, end: 132, kind: "pasted_unknown", segmentRef: null },
  // ORIG-VRSTA-SRV: a range whose source was not confirmed reads pasted_unknown with unknownInput.
  {
    blockId: BLOCK_B,
    start: 132,
    end: 150,
    kind: "pasted_unknown",
    segmentRef: null,
    unknownInput: true,
  },
] as const;

type LektaEdit = { blockId: string; start: number; end: number; before: string };
type Recorded = {
  documentId: string;
  revision: number;
  segments: Segment[];
  lektaEdits: LektaEdit[];
};

/** As app.lekta_edits_add: a valid range, something changed, no overlap in a block. */
function lektaEditsValid(edits: readonly LektaEdit[]): boolean {
  if (edits.some((e) => e.end < e.start || (e.end === e.start && e.before === ""))) return false;
  const sorted = [...edits].sort(
    (a, b) => a.blockId.localeCompare(b.blockId) || a.start - b.start || a.end - b.end,
  );
  return sorted.every((e, i) => {
    const previous = sorted[i - 1];
    if (previous === undefined || previous.blockId !== e.blockId) return true;
    return previous.end <= e.start && !(previous.start === e.start && previous.end === e.start);
  });
}
type Segment = {
  blockId: string;
  start: number;
  end: number;
  kind: (typeof FAKE_ORIGIN_SHARES)[number]["kind"];
  segmentRef: string | null;
  unknownInput?: true;
  note?: number;
};
const RECORDED = new WeakMap<object, Recorded[]>();

export const ORIGIN_HANDLERS: Handlers = {
  "work.origin-composition.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null) {
      return { error: "not_found" };
    }
    // EF-217: switched off for the course, it is answered to nobody.
    if (!analyticsShown(state, work, "origin_composition")) return { error: "not_found" };
    const parts = fakeOriginShares(state, work.documentId, true);
    return { status: 200, body: { parts, basis: basisOf(parts) } };
  },
  "work.origin-composition-second.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null) {
      return { error: "not_found" };
    }
    // EF-217: switched off for the course, it is answered to nobody.
    if (!analyticsShown(state, work, "origin_composition")) return { error: "not_found" };
    const parts = fakeOriginShares(state, work.documentId, false);
    return { status: 200, body: { parts, basis: basisOf(parts) } };
  },
  "work.origin-changes.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner") {
      return { error: "not_found" };
    }
    const { kind, characters } = body as { kind: FakeOriginKind; characters: number };
    if (kind === "pasted_known") return { error: "invalid_input" };
    const key = requestKeyOf(state, account.id, "work.origin-changes.post", body.requestKey, [
      work.documentId,
      kind,
      characters,
    ]);
    if (key.use === "other") return { error: "invalid_input" };
    if (key.outcomeId !== null) return { status: 201, body: { changeId: key.outcomeId } };
    const change = { id: randomUUID(), documentId: work.documentId, kind, characters };
    CHANGES.set(state, [...(CHANGES.get(state) ?? []), change]);
    key.remember(change.id);
    return { status: 201, body: { changeId: change.id } };
  },
  "work.origin-change-explanation.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner") {
      return { error: "not_found" };
    }
    const { changeId } = body as { changeId: string };
    const change = (CHANGES.get(state) ?? []).find(
      (c) => c.id === changeId && c.documentId === work.documentId && c.kind === "pasted_unknown",
    );
    if (change !== undefined) change.kind = "pasted_known";
    return { status: 200, body: { explained: change !== undefined } };
  },
  "work.origin-segments.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null) {
      return { error: "not_found" };
    }
    const asked = query.revision === undefined ? null : Number(query.revision);
    if (asked !== null && !Number.isSafeInteger(asked)) return { error: "invalid_input" };
    const recorded = (RECORDED.get(state) ?? [])
      .filter((r) => r.documentId === work.documentId && (asked === null || r.revision <= asked))
      .sort((a, b) => b.revision - a.revision)[0];
    if (recorded !== undefined) {
      return {
        status: 200,
        body: {
          revision: recorded.revision,
          segments: recorded.segments.map((s) => ({ ...s })),
          lektaEdits: recorded.lektaEdits.map((e) => ({ ...e })),
        },
      };
    }
    if (asked !== null && asked < FAKE_ORIGIN_SEGMENTS_REVISION) {
      return { status: 200, body: { revision: null, segments: [], lektaEdits: [] } };
    }
    return {
      status: 200,
      body: {
        revision: FAKE_ORIGIN_SEGMENTS_REVISION,
        segments: FAKE_ORIGIN_SEGMENTS.map((segment) => ({ ...segment })),
        lektaEdits: [],
      },
    };
  },
  "work.origin-shares.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null) {
      return { error: "not_found" };
    }
    // EF-217: switched off for the course, it is answered to nobody.
    if (!analyticsShown(state, work, "origin_composition")) return { error: "not_found" };
    const asked = query.revision === undefined ? null : Number(query.revision);
    if (asked !== null && !Number.isSafeInteger(asked)) return { error: "invalid_input" };
    const recorded = (RECORDED.get(state) ?? [])
      .filter((r) => r.documentId === work.documentId && (asked === null || r.revision <= asked))
      .sort((a, b) => b.revision - a.revision)[0];
    const invented = asked === null || asked >= FAKE_ORIGIN_SEGMENTS_REVISION;
    const revision = recorded?.revision ?? (invented ? FAKE_ORIGIN_SEGMENTS_REVISION : null);
    const shownRevision = asked ?? revision ?? 0;
    const segments: readonly Segment[] =
      recorded?.segments ?? (invented ? FAKE_ORIGIN_SEGMENTS : []);
    const totals = new Map(FAKE_ORIGIN_KINDS_WITH_UNKNOWN.map((kind) => [kind, 0]));
    for (const { start, end, kind, unknownInput } of segments) {
      const counted = unknownInput ? "unknown_input" : kind;
      totals.set(counted, totals.get(counted)! + end - start);
    }
    const basisCharacters = [...totals.values()].reduce((sum, count) => sum + count, 0);
    const known = recorded === undefined ? "complete" : "unknown_length";
    return {
      status: 200,
      body: {
        shownRevision,
        revision,
        state: revision === null ? "none" : revision < shownRevision ? "older_revision" : known,
        basisCharacters,
        textCharacters:
          recorded === undefined && revision === shownRevision ? basisCharacters : null,
        parts: [...totals].map(([kind, characters]) => ({
          kind,
          percent:
            basisCharacters === 0 ? 0 : Math.round((1000 * characters) / basisCharacters) / 10,
          characters,
        })),
        comparedWithSignedRecord: false,
        // ED-POB-37: a revision counted with its notes says so.
        ...(segments.some((s) => s.note !== undefined) ? { countVersion: 2 } : {}),
      },
    };
  },
  "work.origin-segments.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner") {
      return { error: "not_found" };
    }
    const input = body as {
      revision: number;
      segments: (Omit<Segment, "segmentRef"> & { segmentRef?: string; changeId?: string })[];
      lektaEdits?: LektaEdit[];
    };
    const lektaEdits = input.lektaEdits ?? [];
    if (!lektaEditsValid(lektaEdits)) return { error: "invalid_input" };
    if (input.segments.some((s) => s.end <= s.start)) return { error: "invalid_input" };
    // As the server: unknownInput only with pasted_unknown and without a change.
    if (
      input.segments.some(
        (s) =>
          s.unknownInput !== undefined && (s.kind !== "pasted_unknown" || s.changeId !== undefined),
      )
    ) {
      return { error: "invalid_input" };
    }
    const all = RECORDED.get(state) ?? [];
    if (all.some((r) => r.documentId === work.documentId && r.revision === input.revision)) {
      return { error: "conflict" };
    }
    all.push({
      documentId: work.documentId,
      revision: input.revision,
      segments: input.segments.map((s) => ({
        blockId: s.blockId,
        start: s.start,
        end: s.end,
        kind: s.kind,
        segmentRef: s.segmentRef ?? null,
        ...(s.unknownInput === true ? { unknownInput: true as const } : {}),
        ...(s.note === undefined ? {} : { note: s.note }),
      })),
      lektaEdits: lektaEdits.map((e) => ({
        blockId: e.blockId,
        start: e.start,
        end: e.end,
        before: e.before,
      })),
    });
    RECORDED.set(state, all);
    return { status: 201, body: { revision: input.revision, recorded: input.segments.length } };
  },
};
