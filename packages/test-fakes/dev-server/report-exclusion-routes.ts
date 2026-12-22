// A teacher's exclusions of items of a work's report on the dev fake server
// (work.report-exclusions.get and .post, work.report-exclusion-restore.post,
// IZVJ-UKLONI-IZVOR-SRV): a reader of the work (readerOf "teacher") excludes a
// range of origin or a finding of the match with a required reason and
// restores it; the owner and the reader read the same record; the owner
// writing and anyone else read 404. The fake knows the invented ranges of
// FAKE_ORIGIN_SEGMENTS (revision 3) and the one invented answer of the
// assistant (MESSAGE); the real rules are app.exclude_from_report,
// app.restore_to_report and app.report_exclusions. Exclusions live in memory
// beside the state and are never removed.
import { MESSAGE } from "./assistant-match-routes.ts";
import { FAKE_ORIGIN_SEGMENTS, FAKE_ORIGIN_SEGMENTS_REVISION } from "./origin-routes.ts";
import type { Handlers } from "./server.ts";
import { readerOf } from "./state.ts";

type Target =
  | { kind: "origin_segment"; revision: number; blockId: string; start: number; end: number }
  | { kind: "assistant_match"; segmentRef: string; messageId: string };
type Actor = { name: string | null; role: "teacher" };
type Exclusion = {
  exclusionId: string;
  target: Target;
  reason: string;
  text: string;
  excludedBy: Actor;
  excludedAt: string;
  restoration: { text: string; restoredBy: Actor; restoredAt: string } | null;
};
const EXCLUSIONS = new WeakMap<object, Map<string, Exclusion[]>>();

function listOf(state: object, documentId: string): Exclusion[] {
  const works = EXCLUSIONS.get(state) ?? new Map<string, Exclusion[]>();
  EXCLUSIONS.set(state, works);
  const list = works.get(documentId) ?? [];
  works.set(documentId, list);
  return list;
}

function inReport(target: Target): boolean {
  if (target.kind === "assistant_match") return target.messageId === MESSAGE;
  return (
    target.revision === FAKE_ORIGIN_SEGMENTS_REVISION &&
    FAKE_ORIGIN_SEGMENTS.some(
      (s) => s.blockId === target.blockId && s.start === target.start && s.end === target.end,
    )
  );
}

/** The n-th exclusion of a work, deterministic so a scenario can name it. */
export function exclusionIdOf(n: number): string {
  return `000000e1-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

const sameTarget = (a: Target, b: Target): boolean => JSON.stringify(a) === JSON.stringify(b);

export const REPORT_EXCLUSION_HANDLERS: Handlers = {
  "work.report-exclusions.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null) {
      return { error: "not_found" };
    }
    const exclusions = listOf(state, work.documentId).map((e) => structuredClone(e));
    return { status: 200, body: { exclusions } };
  },
  "work.report-exclusions.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher") {
      return { error: "not_found" };
    }
    const input = body as { target: Target; reason: string; text: string };
    if (input.target.kind === "origin_segment" && input.target.end <= input.target.start) {
      return { error: "invalid_input" };
    }
    if (!inReport(input.target)) return { error: "not_found" };
    const list = listOf(state, work.documentId);
    if (list.some((e) => e.restoration === null && sameTarget(e.target, input.target))) {
      return { error: "conflict" };
    }
    if (list.length >= 1000) return { error: "invalid_input" };
    const exclusion: Exclusion = {
      exclusionId: exclusionIdOf(list.length + 1),
      target: structuredClone(input.target),
      reason: input.reason,
      text: input.text,
      excludedBy: { name: `${account.givenName} ${account.familyName}`, role: "teacher" },
      excludedAt: now.toISOString(),
      restoration: null,
    };
    list.push(exclusion);
    return { status: 201, body: structuredClone(exclusion) };
  },
  "work.report-exclusion-restore.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        params.exclusionId ?? "",
      )
    ) {
      return { error: "invalid_input" };
    }
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher") {
      return { error: "not_found" };
    }
    const exclusion = listOf(state, work.documentId).find(
      (e) => e.exclusionId === params.exclusionId,
    );
    if (exclusion === undefined) return { error: "not_found" };
    if (exclusion.restoration !== null) return { error: "conflict" };
    exclusion.restoration = {
      text: (body as { text: string }).text,
      restoredBy: { name: `${account.givenName} ${account.familyName}`, role: "teacher" },
      restoredAt: now.toISOString(),
    };
    return { status: 200, body: structuredClone(exclusion) };
  },
};
