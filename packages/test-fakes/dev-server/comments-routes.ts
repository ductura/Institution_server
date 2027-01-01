// Delayed comments, the comment bank and the review mark on the dev fake
// server (SRV-1703, D-51, N-03, N-05): the drafts of a teacher on a work, the
// teacher's saved comments and the revision a teacher last reviewed. The real
// rules, the 500 and 200 bounds and the refusals are collaboration.*_draft,
// publish_comments, the comment templates and mark_work_reviewed in PostgreSQL.
// This fake keeps the same separation (a draft is its author's alone, a bank entry
// too unless its author shares it with the co-teachers of a course; a student has
// no route to either). The structured route
// uses the two submitted snapshots the fake stores instead of replaying evidence.
import { randomUUID } from "node:crypto";

import {
  blocksOf,
  compareStructuredSnapshots,
  diffBlocks,
  MAX_COMPARE_BLOCKS,
} from "../../../server/evidence/index.ts";

import type { Handlers } from "./server.ts";
import { readerOf, teachesCourse, type Account, type State } from "./state.ts";

type Draft = {
  readonly threadId: string;
  readonly commentId: string;
  readonly position: number;
  readonly text: string;
  readonly anchor: Record<string, unknown> | null;
  readonly state: "open";
  readonly createdWindow: string;
  readonly kind?: "must" | "sugg" | "q" | "praise" | null;
  readonly authorId: string;
  readonly documentId: string;
};
export type BankEntry = {
  readonly id: string;
  readonly kind: "must" | "sugg" | "q" | "praise";
  readonly text: string;
  readonly label: string | null;
  readonly category: "structure" | "citation" | "language" | "content" | null;
  /** ARH-E7-SRV: the course whose other teachers see the entry too; null for a private one. */
  readonly sharedCourseId: string | null;
  readonly createdAt: string;
};

const COUNTERS = new WeakMap<State, number>();
/**
 * The next id of a fake state: fixed and in order (`c1700000-0000-4000-8000-`
 * then 12 digits), so a scenario can address what an earlier step wrote.
 */
function nextId(state: State): string {
  const n = (COUNTERS.get(state) ?? 0) + 1;
  COUNTERS.set(state, n);
  return `c1700000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

const DRAFTS = new WeakMap<State, Draft[]>();
const BANKS = new WeakMap<State, Map<string, BankEntry[]>>();
const REVIEWS = new WeakMap<State, Map<string, { revision: number; at: string }>>();

const draftsOf = (state: State) => {
  let all = DRAFTS.get(state);
  if (all === undefined) DRAFTS.set(state, (all = []));
  return all;
};
/** Whether the account has a draft that opens this thread on this work. */
export const draftThread = (
  state: State,
  account: Account,
  { documentId, threadId }: { documentId: string; threadId: string },
): boolean =>
  draftsOf(state).some(
    (d) =>
      d.authorId === account.id &&
      d.documentId === documentId &&
      d.threadId === threadId &&
      d.position === 1,
  );
/** NF-N-SKUPNO-SRV: gives away every draft of the author on one work; how many were published. */
export function publishDraftsOf(state: State, authorId: string, documentId: string): number {
  const drafts = draftsOf(state);
  const own = drafts.filter((d) => d.authorId === authorId && d.documentId === documentId);
  DRAFTS.set(
    state,
    drafts.filter((d) => !own.includes(d)),
  );
  return own.length;
}
export const bankOf = (state: State, accountId: string) => {
  let all = BANKS.get(state);
  if (all === undefined) BANKS.set(state, (all = new Map()));
  let one = all.get(accountId);
  if (one === undefined) all.set(accountId, (one = []));
  return one;
};
/** The 422 for a course the caller does not teach, with the reason the server gives. */
const courseNotTaught = () => ({
  error: "invalid_input" as const,
  // `body` replaces the vector's, so it is the whole problem.
  body: {
    error: "invalid_input",
    code: "invalid_input",
    messageKey: "errors.invalidInput",
    status: 422,
    requestId: randomUUID(),
    reason: "course_not_taught",
    reasonKey: "errors.courseNotTaught",
  },
});
const teaches = (state: State, account: Account | undefined, courseId: string) =>
  account !== undefined &&
  state.courses.some((course) => course.id === courseId && teachesCourse(course, account));
/**
 * ARH-E7-SRV: the entries an account sees: its own first, then those a co-teacher shares with a
 * course both still teach, oldest first, up to 200 together.
 */
export function visibleBankOf(
  state: State,
  account: Account,
): (BankEntry & { readonly mine: boolean })[] {
  const own = bankOf(state, account.id).map((entry) => ({ ...entry, mine: true }));
  const shared = [...(BANKS.get(state) ?? [])]
    .filter(([ownerId]) => ownerId !== account.id)
    .flatMap(([ownerId, entries]) => {
      const owner = state.accounts.find((a) => a.id === ownerId);
      return entries.filter(
        ({ sharedCourseId: course }) =>
          course !== null && teaches(state, account, course) && teaches(state, owner, course),
      );
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((entry) => ({ ...entry, mine: false }));
  return [...own, ...shared].slice(0, 200);
}
/** The entries for a request: the shared ones only for a client that asks for them, as on the server. */
export const bankFor = (state: State, account: Account, prefer: string | null | undefined) =>
  visibleBankOf(state, account).filter(
    (entry) => entry.mine || prefer === "include-shared-entries",
  );
const reviewsOf = (state: State) => {
  let all = REVIEWS.get(state);
  if (all === undefined) REVIEWS.set(state, (all = new Map()));
  return all;
};

/** The five-minute window of an instant, as the access log and the comments give it. */
const windowOf = (now: Date) =>
  new Date(Math.floor(now.getTime() / 300_000) * 300_000).toISOString();

function submittedBounds(reviewed: number | null, submitted: readonly number[]) {
  const last = (revisions: readonly number[]) =>
    revisions.length === 0 ? null : Math.max(...revisions);
  return {
    fromRevision: reviewed === null ? null : last(submitted.filter((r) => r <= reviewed)),
    toRevision: last(submitted),
  };
}

export const COMMENTS_HANDLERS: Handlers = {
  "work.comment-drafts.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    const own = draftsOf(state).filter(
      (d) => d.authorId === account.id && d.documentId === params.documentId,
    );
    return {
      status: 200,
      body: {
        drafts: own.map(({ authorId: _author, documentId: _document, kind, ...draft }) => ({
          ...draft,
          kind: kind ?? null,
          // OC-22: on the draft that opens the thread.
          criterion:
            draft.position === 1 ? (state.threadCriteria.get(draft.threadId) ?? null) : null,
        })),
      },
    };
  },
  "work.comment-drafts.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    if (body.text.trim() === "") return { error: "invalid_input" };
    const drafts = draftsOf(state);
    if ("anchor" in body) {
      const threadId = nextId(state);
      drafts.push({
        threadId,
        commentId: nextId(state),
        position: 1,
        text: body.text,
        anchor: { ...body.anchor },
        state: "open",
        createdWindow: windowOf(now),
        authorId: account.id,
        documentId: work!.documentId,
      });
      return { status: 201, body: { threadId } };
    }
    const first = drafts.find(
      (d) =>
        d.threadId === body.threadId &&
        d.authorId === account.id &&
        d.documentId === params.documentId,
    );
    if (first === undefined) return { error: "not_found" };
    const commentId = nextId(state);
    drafts.push({
      ...first,
      commentId,
      position: drafts.filter((d) => d.threadId === first.threadId).length + 1,
      text: body.text,
      createdWindow: windowOf(now),
    });
    return { status: 201, body: { commentId } };
  },
  "work.comment-drafts-second.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    if (body.text.trim() === "") return { error: "invalid_input" };
    const threadId = nextId(state);
    draftsOf(state).push({
      threadId,
      commentId: nextId(state),
      position: 1,
      text: body.text,
      anchor: body.anchor === null ? null : { ...body.anchor },
      state: "open",
      createdWindow: windowOf(now),
      kind: body.kind ?? null,
      authorId: account.id,
      documentId: work!.documentId,
    });
    return { status: 201, body: { threadId } };
  },
  "work.comment-draft.delete": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const drafts = draftsOf(state);
    const at = drafts.findIndex(
      (d) => d.commentId === params.commentId && d.authorId === account.id,
    );
    if (at === -1) return { error: "not_found" };
    const [gone] = drafts.splice(at, 1);
    if (gone!.position === 1) {
      for (let i = drafts.length - 1; i >= 0; i -= 1) {
        if (drafts[i]!.threadId === gone!.threadId) drafts.splice(i, 1);
      }
    }
    return { status: 204 };
  },
  "work.comments.publish.post": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    const drafts = draftsOf(state);
    const mine = (d: Draft) => d.authorId === account.id && d.documentId === params.documentId;
    const own = drafts.filter(mine);
    if (own.length === 0) return { error: "conflict" };
    DRAFTS.set(
      state,
      drafts.filter((d) => !mine(d)),
    );
    return { status: 200, body: { published: own.length } };
  },
  "work.comments.publish-selected.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    const drafts = draftsOf(state);
    const mine = (d: Draft) => d.authorId === account.id && d.documentId === params.documentId;
    const own = new Set(drafts.filter(mine).map((d) => d.commentId.toLowerCase()));
    const draftIds = (body as { draftIds: string[] }).draftIds;
    const seen = new Set(draftIds.map((id) => id.toLowerCase()));
    // As the real route: a repeated id is not a draft seen twice, it is a list that does not match.
    if (
      own.size === 0 ||
      seen.size !== draftIds.length ||
      own.size !== seen.size ||
      [...own].some((id) => !seen.has(id))
    ) {
      return { error: "conflict" };
    }
    DRAFTS.set(
      state,
      drafts.filter((d) => !mine(d)),
    );
    return { status: 200, body: { published: own.size } };
  },
  "teacher.comment-bank.get": ({ state, account, header }) => {
    if (account === null) return { error: "unauthorized" };
    const prefer = header("prefer");
    const entries = bankFor(state, account, prefer);
    if (prefer === "include-shared-entries") return { status: 200, body: { entries } };
    // Older clients reject unknown response fields.
    const own = entries.map(({ sharedCourseId: _course, mine: _mine, ...entry }) => entry);
    return { status: 200, body: { entries: own } };
  },
  "teacher.comment-bank.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("teacher")) return { error: "not_found" };
    const bank = bankOf(state, account.id);
    if (body.text.trim() === "" || bank.length >= 200) return { error: "invalid_input" };
    const sharedCourseId = body.sharedCourseId ?? null;
    if (sharedCourseId !== null && !teaches(state, account, sharedCourseId))
      return courseNotTaught();
    const entry: BankEntry = {
      id: nextId(state),
      kind: body.kind,
      text: body.text,
      label: body.label ?? null,
      category: body.category ?? null,
      sharedCourseId,
      createdAt: now.toISOString(),
    };
    bank.push(entry);
    return { status: 201, body: { id: entry.id, createdAt: entry.createdAt } };
  },
  "teacher.comment-bank-entry.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const bank = bankOf(state, account.id);
    const at = bank.findIndex((e) => e.id === params.entryId);
    if (at === -1) return { error: "not_found" };
    if (body.text.trim() === "" || (body.label ?? "x").trim() === "")
      return { error: "invalid_input" };
    const { sharedCourseId } = body;
    if (sharedCourseId && !teaches(state, account, sharedCourseId)) return courseNotTaught();
    bank[at] = {
      ...bank[at]!,
      kind: body.kind,
      text: body.text,
      label: body.label ?? null,
      category: body.category ?? null,
      // An absent field leaves the sharing as it is.
      ...(sharedCourseId === undefined ? {} : { sharedCourseId }),
    };
    return { status: 204 };
  },
  "teacher.comment-bank.delete": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const bank = bankOf(state, account.id);
    const at = bank.findIndex((e) => e.id === params.entryId);
    if (at === -1) return { error: "not_found" };
    bank.splice(at, 1);
    return { status: 204 };
  },
  "work.review.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher") {
      return { error: "not_found" };
    }
    if (work.revision < 1) return { error: "conflict" };
    const mark = { revision: work.revision, at: now.toISOString() };
    reviewsOf(state).set(`${account.id}:${work.documentId}`, mark);
    return { status: 200, body: { reviewedRevision: mark.revision, reviewedAt: mark.at } };
  },
  "work.review-second.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher") {
      return { error: "not_found" };
    }
    const seen = body.reviewedRevision;
    if (seen > work.revision) return { error: "conflict" };
    const key = `${account.id}:${work.documentId}`;
    const standing = reviewsOf(state).get(key);
    // The mark never goes back: an older seen revision answers the mark that stands.
    const mark =
      standing !== undefined && standing.revision > seen
        ? standing
        : { revision: seen, at: now.toISOString() };
    reviewsOf(state).set(key, mark);
    return { status: 200, body: { reviewedRevision: mark.revision, reviewedAt: mark.at } };
  },
  "work.submitted-round.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner") {
      return { error: "not_found" };
    }
    const [toRevision = null, fromRevision = null] = [
      ...new Set(work.submittedRevisions ?? []),
    ].sort((a, b) => b - a);
    if (fromRevision === null || toRevision === null) {
      return { status: 200, body: { fromRevision, toRevision, changed: false, blocks: [] } };
    }
    const earlier = work.versionSnapshots.get(fromRevision);
    const later = work.versionSnapshots.get(toRevision);
    if (earlier === undefined || later === undefined) return { error: "unavailable" };
    const before = blocksOf(Buffer.from(earlier, "base64").toString("utf8"));
    const after = blocksOf(Buffer.from(later, "base64").toString("utf8"));
    if (
      before === null ||
      after === null ||
      before.length > MAX_COMPARE_BLOCKS ||
      after.length > MAX_COMPARE_BLOCKS
    ) {
      return { error: "unavailable" };
    }
    const blocks = diffBlocks(before, after);
    return {
      status: 200,
      body: {
        fromRevision,
        toRevision,
        changed: blocks.some((block) => block.change !== "unchanged"),
        blocks,
      },
    };
  },
  "work.changes-since-review.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher") {
      return { error: "not_found" };
    }
    const mark = reviewsOf(state).get(`${account.id}:${work.documentId}`);
    const reviewed = mark?.revision ?? null;
    const { fromRevision, toRevision } = submittedBounds(reviewed, work.submittedRevisions ?? []);
    return {
      status: 200,
      body: {
        reviewedRevision: reviewed,
        reviewedAt: mark?.at ?? null,
        currentRevision: work.revision,
        fromRevision,
        toRevision,
        changed: fromRevision !== null && toRevision !== null && toRevision > fromRevision,
        blocks: [],
      },
    };
  },
  "work.changes-since-review-structured.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher") {
      return { error: "not_found" };
    }
    const mark = reviewsOf(state).get(`${account.id}:${work.documentId}`);
    const reviewedRevision = mark?.revision ?? null;
    const { fromRevision, toRevision } = submittedBounds(
      reviewedRevision,
      work.submittedRevisions ?? [],
    );
    const head = {
      reviewedRevision,
      reviewedAt: mark?.at ?? null,
      currentRevision: work.revision,
      fromRevision,
      toRevision,
    };
    if (fromRevision === null || toRevision === null || toRevision <= fromRevision) {
      return { status: 200, body: { ...head, changed: false, blocks: [], moves: [] } };
    }
    const earlier = work.versionSnapshots.get(fromRevision);
    const later = work.versionSnapshots.get(toRevision);
    if (earlier === undefined || later === undefined) return { error: "unavailable" };
    const result = compareStructuredSnapshots(
      Buffer.from(earlier, "base64").toString("utf8"),
      Buffer.from(later, "base64").toString("utf8"),
      fromRevision,
      toRevision,
    );
    if (result.status !== "ok") return { error: "unavailable" };
    const { blocks, moves } = result;
    return {
      status: 200,
      body: {
        ...head,
        changed: moves.length > 0 || blocks.some((block) => block.change !== "unchanged"),
        blocks,
        moves,
      },
    };
  },
};
