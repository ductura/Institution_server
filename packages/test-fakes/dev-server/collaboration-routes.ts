// Live view, comments, revision requests and the process summary of the dev
// fake server. Who may read a work is its student and the teachers of its
// course (readerOf); a teacher's read of the live state, the summary or the
// replay lands in the access log the student sees.
import { createHash, randomUUID } from "node:crypto";

import { applySuggestion, type CanonicalDocument } from "../../../server/domain/index.ts";
import type { Operations } from "../../contracts/index.ts";
import { latestRubricIds } from "./assignment-rubric-routes.ts";
import { draftThread } from "./comments-routes.ts";
import { mayResolveOwn } from "./own-thread.ts";
import { contentOf, requestKeyOf } from "./request-key.ts";
import type { Context, Handlers } from "./server.ts";
import {
  readerOf,
  recordOpening,
  type DevSuggestion,
  type AccessEntry,
  type Account,
  type RevisionRequest,
  type State,
} from "./state.ts";
import { titleOf } from "./work-interview.ts";
import { processSummary } from "./work.ts";

type RevisionRow = Extract<
  Operations["collaboration.revision-requests.post"]["success"]["body"],
  { requests: unknown }
>["requests"][number];
type RevisionBody = Operations["collaboration.revision-requests.post"]["body"];
type CommentBody = Operations["collaboration.comments.post"]["body"];

/** The five-minute window of an instant, the only time a collaborator sees. */
export const windowOf = (iso: string): string => {
  const time = Date.parse(iso);
  return new Date(time - (time % 300_000)).toISOString();
};

function logRead(
  state: State,
  documentId: string,
  readerId: string,
  now: Date,
  surface: AccessEntry["surface"],
) {
  recordOpening(state, { documentId, readerId, role: "teacher", surface }, now);
}

function readProcessSummary({
  state,
  account,
  body,
  now,
}: Pick<Context<"projection.process-summary.post">, "state" | "account" | "body" | "now">) {
  const work = state.works.find((item) => item.documentId === body.documentId);
  const reader = readerOf(state, work, account);
  if (work === undefined || reader === null || account === null) return null;
  if (reader === "teacher") logRead(state, work.documentId, account.id, now, "process_summary");
  return processSummary(work);
}

function revisionRow(r: RevisionRequest, me: string): RevisionRow {
  const response =
    r.response === null
      ? {
          response_kind: null,
          response_explanation: null,
          response_revision: null,
          response_is_own: null,
          response_window: null,
        }
      : {
          response_kind: r.response.kind,
          response_explanation: r.response.explanation,
          response_revision: r.response.revision,
          response_is_own: r.response.byId === me,
          response_window: windowOf(r.response.at),
        };
  const closing =
    r.closing === null
      ? {
          closed_as: null,
          closed_is_own: null,
          closed_window: null,
          accepted_revision: null,
          accepted_range_hash: null,
        }
      : r.closing.as === "accepted"
        ? {
            closed_as: "accepted" as const,
            closed_is_own: r.closing.byId === me,
            closed_window: windowOf(r.closing.at),
            accepted_revision: r.closing.acceptedRevision ?? 0,
            accepted_range_hash: r.closing.rangeHash,
          }
        : {
            closed_as: r.closing.as,
            closed_is_own: r.closing.byId === me,
            closed_window: windowOf(r.closing.at),
            accepted_revision: null,
            accepted_range_hash: null,
          };
  return {
    request_id: r.id,
    request_state: r.state,
    request_version: r.version,
    request_row_seq: r.seq,
    anchor: r.anchor,
    version: r.version,
    instruction: r.instruction,
    requested_revision: r.requestedRevision,
    due_at: r.dueAt,
    opened_is_own: r.openerId === me,
    opened_window: windowOf(r.openedAt),
    ...response,
    ...closing,
  } as RevisionRow;
}

/**
 * The keys of the body each action reads. The validator accepts any body of
 * the union; the body must be the one of its action (else 422), as the
 * server reads the body by the action in the path.
 */
const COMMENT_KEYS = {
  create: ["anchor", "body", "documentId"],
  reply: ["body", "threadId"],
  resolve: ["threadId"],
  reopen: ["threadId"],
  delete: ["commentId"],
  list: ["documentId"],
} as const;
const REVISION_KEYS = {
  create: ["anchor", "documentId", "instruction", "requestedRevision"],
  respond: ["expectedSeq", "explanation", "kind", "requestId", "responseRevision"],
  accept: ["acceptedAnchor", "acceptedRevision", "expectedSeq", "rangeHash", "requestId"],
  rereview: ["expectedSeq", "instruction", "requestId", "requestedRevision"],
  reopen: ["expectedSeq", "requestId"],
  withdraw: ["expectedSeq", "requestId"],
  list: ["documentId"],
} as const;

/** The linked criterion of a thread as `reader` may read it (OC-22). */
function criterionFor(
  state: State,
  threadId: string,
  work: { readonly assignmentId: string },
  reader: "teacher" | "owner",
) {
  const linked = state.threadCriteria.get(threadId);
  if (linked === undefined) return null;
  return reader === "teacher" ||
    titleOf(state, work.assignmentId, linked.criterionId) === linked.title
    ? linked
    : null;
}

const hasKeys = (body: object, keys: readonly string[]): boolean =>
  Object.keys(body).sort().join() === [...keys].sort().join();

/** Which state each action moves a request from, and who may do it. */
const TRANSITIONS = {
  respond: { from: ["open", "reopened"], by: "owner" },
  accept: { from: ["responded"], by: "teacher" },
  reopen: { from: ["responded"], by: "teacher" },
  rereview: { from: ["responded", "reopened"], by: "teacher" },
  withdraw: { from: ["open", "responded", "reopened"], by: "teacher" },
} as const;

function latestSubmitted(state: State, work: Work) {
  const snapshots = work.submittedSnapshots ?? [];
  const index = snapshots.findLastIndex(
    (snapshot) =>
      !state.submissionWithdrawals.some(
        (entry) => entry.submission.payload.submissionId === snapshot.id,
      ),
  );
  const current = snapshots[index];
  return current === undefined ? undefined : { ...current, attempt: index + 1 };
}
function namedSnapshot(state: State, work: Work, account: Account) {
  const shared = work.revisionShares?.find((entry) => entry.teacherId === account.id);
  if (shared === undefined || shared.revision <= (latestSubmitted(state, work)?.revision ?? 0))
    return undefined;
  const bytes = work.versionSnapshots.get(shared.revision);
  return bytes === undefined
    ? undefined
    : { ...shared, json: Buffer.from(bytes, "base64").toString("utf8") };
}
function canReadSharedDiscussion(work: Work, actor: Account, shareId: string | undefined): boolean {
  return (
    shareId === undefined ||
    work.studentId === actor.id ||
    (work.revisionShares ?? []).some(
      (share) => share.shareId === shareId && share.teacherId === actor.id,
    )
  );
}
export const COLLABORATION_HANDLERS: Handlers = {
  "live.document.get": ({ state, account, params, header, now }) => {
    const work = state.works.find((w) => w.documentId === params.documentId);
    const reader = readerOf(state, work, account);
    if (work === undefined || reader === null || account === null) return { error: "not_found" };
    if (work.live === null) return { status: 204 };
    if (reader === "teacher") logRead(state, work.documentId, account.id, now, "live_view");
    const etag = `"${createHash("sha256").update(work.live.json).digest("hex")}"`;
    if (header("if-none-match") === etag) return { status: 304, headers: { etag } };
    const headers: Record<string, string> = { etag };
    if (work.state === "submitted") headers["ductus-live-state"] = "submitted";
    return { status: 200, headers, body: JSON.parse(work.live.json) as Record<string, unknown> };
  },
  "teacher.work.live.get": ({ state, account, params, header, now }) => {
    const site = header("sec-fetch-site");
    if (header("ductus-protocol") !== "1" || (site !== undefined && site !== "same-origin"))
      return { error: "forbidden" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || account === null || readerOf(state, work, account) !== "teacher")
      return { error: "not_found" };
    const named = namedSnapshot(state, work, account);
    const submitted = latestSubmitted(state, work);
    const shown = named ?? submitted;
    if (shown === undefined) return { status: 204 };
    const etag = '"' + createHash("sha256").update(shown.json).digest("hex") + '"';
    const headers = {
      etag,
      "ductus-live-state": named === undefined ? "submitted" : "shared",
      "ductus-live-revision": String(shown.revision),
      ...(named === undefined && submitted !== undefined
        ? { "ductus-live-attempt": String(submitted.attempt) }
        : {}),
    };
    logRead(
      state,
      work.documentId,
      account.id,
      now,
      named === undefined ? "submitted_text" : "live_view",
    );
    if (header("if-none-match") === etag) return { status: 304, headers };
    return { status: 200, headers, body: JSON.parse(shown.json) as Record<string, unknown> };
  },
  "student.work.revision-shares.get": ({ state, account, params }) => {
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner")
      return { error: "not_found" };
    const teachers = state.accounts
      .filter((candidate) => readerOf(state, work, candidate) === "teacher")
      .map(({ id, givenName, familyName }) => ({
        teacherId: id,
        name: `${givenName} ${familyName}`,
      }));
    return { status: 200, body: { teachers, shares: work.revisionShares ?? [] } };
  },
  "student.work.revision-shares.post": ({ state, account, params, body }) => {
    const work = state.works.find((w) => w.documentId === params.documentId);
    const teacher = state.accounts.find((candidate) => candidate.id === body.teacherId) ?? null;
    if (
      work === undefined ||
      readerOf(state, work, account) !== "owner" ||
      readerOf(state, work, teacher) !== "teacher"
    )
      return { error: "not_found" };
    if (
      !work.versionSnapshots.has(body.revision) ||
      body.revision <= (latestSubmitted(state, work)?.revision ?? 0)
    )
      return { error: "conflict" };
    if (!account) return { error: "not_found" };
    const intent = requestKeyOf(
      state,
      account.id,
      "student.work.revision-shares.post",
      body.requestKey,
      [work.documentId, ...contentOf(body)],
    );
    const prior = work.revisionShares?.find((grant) => grant.teacherId === body.teacherId);
    if (intent.use === "repeat" && prior?.shareId === intent.outcomeId && prior)
      return { status: 201, body: prior };
    if (intent.use !== "new" || prior?.revision === body.revision) return { error: "conflict" };
    const share = { teacherId: body.teacherId, revision: body.revision, shareId: randomUUID() };
    intent.remember(share.shareId);
    work.revisionShares = [
      ...(work.revisionShares ?? []).filter((old) => old.teacherId !== body.teacherId),
      share,
    ];
    return { status: 201, body: share };
  },
  "student.work.revision-share.delete": ({ state, account, params }) => {
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (
      work === undefined ||
      readerOf(state, work, account) !== "owner" ||
      !work.revisionShares?.some((share) => share.shareId === params.shareId)
    )
      return { error: "not_found" };
    work.revisionShares = work.revisionShares.filter((share) => share.shareId !== params.shareId);
    return { status: 204 };
  },
  "live.document.put": ({ state, account, params, body, header }) => {
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    if (work.studentId !== account?.id) return { error: "forbidden" };
    if (!Array.isArray(body.nodes)) return { error: "invalid_document" };
    const ifMatch = header("if-match");
    const ifNone = header("if-none-match");
    if ((ifMatch === undefined) === (ifNone === undefined))
      return { error: "precondition_required" };
    const current = work.live?.token ?? null;
    const stale = ifNone === "*" ? current !== null : ifMatch !== `"${current}"`;
    if (stale) return { status: 409, body: { outcome: "conflict", token: current } };
    const json = JSON.stringify(body);
    if (work.live !== null && work.live.json === json)
      return { status: 200, body: { outcome: "unchanged", token: work.live.token } };
    work.live = { json, token: randomUUID() };
    return { status: 200, body: { outcome: "accepted", token: work.live.token } };
  },
  "projection.process-summary.post": (request) => {
    const summary = readProcessSummary(request);
    return summary === null ? { error: "not_found" } : { status: 200, body: summary };
  },
  "projection.process-summary-details.post": (request) => {
    const summary = readProcessSummary(request);
    if (summary === null) return { error: "not_found" };
    const activeEditingMinutes = summary.sessions.items.reduce(
      (total, { from, to }) =>
        total + Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / 60_000)),
      0,
    );
    return {
      status: 200,
      body: {
        summary,
        activeEditingMinutes,
        keyEvents: [],
        // The fake records no pastes or deletions.
        largestPasteCharacters: 0,
        deletionCount: 0,
        // The fake replays no steps, so every session carries only its span.
        sessionWords: summary.sessions.items.map(({ from, to }) => ({ from, to })),
      },
    };
  },
  "collaboration.comments.post": ({ state, account, params, body, now, header }) => {
    if (account === null) return { error: "unauthorized" };
    // create also takes an optional revision (INT-15-SRV) and, with an
    // anchor, an optional suggestion (ED-D-PRIJEDLOG-SRV). create and reply take
    // an optional requestKey (ARH-S9b).
    const keys: readonly string[] = COMMENT_KEYS[params.action];
    const given = Object.keys(body).filter(
      (key) => !["revision", "suggestion", "kind", "requestKey"].includes(key),
    );
    if (
      !hasKeys(body, keys) &&
      !(params.action === "create" && given.sort().join() === [...keys].sort().join()) &&
      !(params.action === "reply" && hasKeys(body, [...keys, "requestKey"]))
    )
      return { error: "invalid_input" };
    const input = body as Partial<Record<string, unknown>> & CommentBody;
    const threadOf = (id: unknown) => state.comments.find((c) => c.threadId === id);
    const documentId =
      typeof input.documentId === "string"
        ? input.documentId
        : (threadOf(input.threadId) ?? state.comments.find((c) => c.id === input.commentId))
            ?.documentId;
    const work = state.works.find((w) => w.documentId === documentId);
    if (work === undefined) return { error: "not_found" };
    const reader = readerOf(state, work, account);
    if (reader === null) return { error: "forbidden" };
    const headerProof = header("ductus-shown-state");
    const proof = headerProof?.startsWith("shared:") ? headerProof : undefined;
    const named =
      proof !== undefined && reader === "teacher" ? namedSnapshot(state, work, account) : undefined;
    if (
      proof !== undefined &&
      (params.action !== "create" ||
        typeof input.suggestion !== "string" ||
        named === undefined ||
        named.revision !== input.revision ||
        proof !== "shared:" + createHash("sha256").update(named.json).digest("hex"))
    )
      return { error: "conflict" };
    const thread = threadOf(input.threadId) ?? state.comments.find((c) => c.id === input.commentId);
    if (!canReadSharedDiscussion(work, account, thread?.revisionShareId))
      return { error: "forbidden" };
    const at = now.toISOString();
    const key = requestKeyOf(
      state,
      account.id,
      `collaboration.comments.${params.action}`,
      typeof input.requestKey === "string" ? input.requestKey : undefined,
      contentOf(named === undefined ? body : { ...body, shareId: named.shareId }),
    );
    switch (params.action) {
      case "create": {
        const kind = "kind" in body ? (body.kind ?? null) : null;
        if (kind && reader !== "teacher") return { error: "forbidden" };
        if (key.use === "other") return { error: "conflict" };
        if (key.outcomeId !== null) return { status: 200, body: { id: key.outcomeId } };
        // As create_revision_comment: a teacher must name a revision, which must
        // exist and be readable (here: 1 to the work's current revision).
        const revision = typeof input.revision === "number" ? input.revision : null;
        if (
          (reader === "teacher" && revision === null) ||
          (revision !== null && (revision < 1 || revision > work.revision))
        )
          return { error: "invalid_input" };
        const threadId = randomUUID();
        const anchor = (input.anchor ?? null) as Record<string, unknown> | null;
        // ED-D-PRIJEDLOG-SRV (20261221710000): the thread and its suggestion
        // together, or neither; the suggestion's checks are suggestions.post's.
        let suggestion: DevSuggestion | undefined;
        if (typeof input.suggestion === "string") {
          if (anchor === null) return { error: "invalid_input" };
          const made = makeSuggestion(
            state,
            named === undefined ? work : { ...work, live: { json: named.json, token: "" } },
            account,
            reader,
            {
              anchor: anchor as DevSuggestion["anchor"],
              text: input.suggestion,
              now,
            },
          );
          if ("error" in made) return made;
          suggestion = {
            ...made.suggestion,
            threadId,
            ...(named === undefined ? {} : { revisionShareId: named.shareId }),
          };
        }
        if (suggestion !== undefined) state.suggestions.push(suggestion);
        state.comments.push({
          id: randomUUID(),
          threadId,
          documentId: work.documentId,
          authorId: account.id,
          body: String(input.body),
          anchor,
          kind,
          revision,
          ...(named === undefined ? {} : { revisionShareId: named.shareId }),
          at,
          deletedAt: null,
        });
        state.threads.set(threadId, "open");
        key.remember(threadId);
        return { status: 200, body: { id: threadId } };
      }
      case "reply": {
        // A repeat is answered also after the thread was resolved.
        if (key.use === "other") return { error: "conflict" };
        if (key.outcomeId !== null) return { status: 200, body: { id: key.outcomeId } };
        const first = threadOf(input.threadId);
        if (first === undefined || state.threads.get(first.threadId) === "resolved")
          return { error: "conflict" };
        const id = randomUUID();
        state.comments.push({
          id,
          threadId: first.threadId,
          documentId: work.documentId,
          authorId: account.id,
          body: String(input.body),
          anchor: null,
          revision: first.revision,
          ...(first.revisionShareId === undefined
            ? {}
            : { revisionShareId: first.revisionShareId }),
          at,
          deletedAt: null,
        });
        if (first.authorId !== account.id) state.threads.set(first.threadId, "answered");
        key.remember(id);
        return { status: 200, body: { id } };
      }
      case "resolve":
      case "reopen": {
        const first = threadOf(input.threadId);
        if (first === undefined) return { error: "not_found" };
        const to = params.action === "resolve" ? "resolved" : "open";
        // Only the teacher reopens; the student resolves with a change or an explanation (OC-40).
        if (reader !== "teacher" && to === "open") return { error: "forbidden" };
        if ((state.threads.get(first.threadId) === "resolved") === (to === "resolved"))
          return { error: "conflict" };
        if (reader !== "teacher" && !mayResolveOwn(state, work, first))
          return { error: "invalid_input" };
        state.threads.set(first.threadId, to);
        // Every change of state clears a confirmation (20261221500000).
        state.confirmedThreads.delete(first.threadId);
        return { status: 204 };
      }
      case "delete": {
        const comment = state.comments.find((c) => c.id === input.commentId);
        if (comment === undefined || comment.authorId !== account.id) return { error: "forbidden" };
        comment.deletedAt ??= at;
        return { status: 204 };
      }
      case "list": {
        const own = state.comments.filter(
          (c) =>
            c.documentId === work.documentId &&
            canReadSharedDiscussion(work, account, c.revisionShareId),
        );
        const comments = own.map((c) => {
          const base = {
            threadId: c.threadId,
            commentId: c.id,
            position: own.filter((o) => o.threadId === c.threadId).indexOf(c),
            authorRole: c.authorId === work.studentId ? ("student" as const) : ("teacher" as const),
            isOwn: c.authorId === account.id,
            anchor: c.anchor,
            state: state.threads.get(c.threadId) ?? "open",
            createdWindow: windowOf(c.at),
            revision: c.revision,
            kind: c.kind ?? null,
            mandatory: c.kind === "must",
            confirmed: state.confirmedThreads.has(c.threadId),
            // SRV-ED-KOM-VISE-MJESTA (D56): the further places, on the opening comment.
            also:
              own.find((o) => o.threadId === c.threadId) === c
                ? (state.threadPlaces.get(c.threadId) ?? [])
                : [],
            // ED-OGL-18-MJESTO-SRV: the title or node of the thread, on the opening comment.
            place:
              own.find((o) => o.threadId === c.threadId) === c
                ? (state.threadPlace.get(c.threadId) ?? null)
                : null,
            // OC-22: the linked criterion, on the opening comment; the student reads it
            // only while the rubric in force has the same one.
            criterion:
              own.find((o) => o.threadId === c.threadId) === c
                ? criterionFor(state, c.threadId, work!, reader!)
                : null,
            // ED-D-PRIJEDLOG-SRV: the thread's suggestion, on the opening comment.
            suggestion: suggestionOf(state, c, own),
          };
          return c.deletedAt === null
            ? { ...base, body: c.body, deletedWindow: null }
            : { ...base, body: null, deletedWindow: windowOf(c.deletedAt) };
        });
        return { status: 200, body: { comments } };
      }
    }
  },
  "collaboration.revision-requests.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    // create also takes an optional dueAt (a whole UTC minute later than now)
    // and an optional requestKey (ARH-S9b).
    const revisionKeys: readonly string[] = REVISION_KEYS[params.action];
    if (
      !hasKeys(body, revisionKeys) &&
      !(
        params.action === "create" &&
        [["dueAt"], ["requestKey"], ["dueAt", "requestKey"]].some((extra) =>
          hasKeys(body, [...revisionKeys, ...extra]),
        )
      )
    )
      return { error: "invalid_input" };
    const input = body as Partial<Record<string, unknown>> & RevisionBody;
    const found = state.revisionRequests.find((r) => r.id === input.requestId);
    const documentId = typeof input.documentId === "string" ? input.documentId : found?.documentId;
    const work = state.works.find((w) => w.documentId === documentId);
    const reader = readerOf(state, work, account);
    if (work === undefined || reader === null) return { error: "forbidden" };
    const at = now.toISOString();
    if (params.action === "list") {
      const requests = state.revisionRequests
        .filter((r) => r.documentId === work.documentId)
        .map((r) => revisionRow(r, account.id));
      return { status: 200, body: { requests } };
    }
    if (params.action === "create") {
      if (reader !== "teacher") return { error: "forbidden" };
      const key = requestKeyOf(
        state,
        account.id,
        "collaboration.revision-requests.create",
        typeof input.requestKey === "string" ? input.requestKey : undefined,
        contentOf(body),
      );
      if (key.use === "other") return { error: "not_allowed" };
      const first = state.revisionRequests.find((r) => r.id === key.outcomeId);
      if (first !== undefined)
        return {
          status: 200,
          body: {
            request_id: first.id,
            row_seq: first.seq,
            version: first.version,
            state: first.state,
            due_at: first.dueAt,
          },
        };
      let dueAt: string | null = null;
      if (input.dueAt !== undefined) {
        const due = input.dueAt;
        if (
          typeof due !== "string" ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/.test(due) ||
          Number.isNaN(Date.parse(due)) ||
          new Date(Date.parse(due)).toISOString() !== due ||
          Date.parse(due) <= now.getTime()
        )
          return { error: "invalid_input" };
        dueAt = due;
      }
      const request: RevisionRequest = {
        id: randomUUID(),
        documentId: work.documentId,
        openerId: account.id,
        openedAt: at,
        anchor: (input.anchor ?? {}) as Record<string, unknown>,
        instruction: String(input.instruction),
        requestedRevision: Number(input.requestedRevision),
        dueAt,
        state: "open",
        seq: 1,
        version: 1,
        response: null,
        closing: null,
      };
      state.revisionRequests.push(request);
      key.remember(request.id);
      return {
        status: 200,
        body: {
          request_id: request.id,
          row_seq: 1,
          version: 1,
          state: "open",
          due_at: dueAt,
        },
      };
    }
    if (found === undefined) return { error: "forbidden" };
    const transition = TRANSITIONS[params.action];
    if (transition.by !== reader) return { error: "forbidden" };
    if (input.expectedSeq !== found.seq)
      return {
        status: 409,
        body: {
          outcome: "conflict",
          row_seq: found.seq,
          version: found.version,
          state: found.state,
        },
      };
    if (!(transition.from as readonly string[]).includes(found.state))
      return { error: "not_allowed" };
    if (params.action === "respond") {
      found.response = {
        kind: input.kind === "declined" ? "declined" : "done",
        explanation: String(input.explanation),
        revision: Number(input.responseRevision),
        byId: account.id,
        at,
      };
      found.closing = null;
      found.state = "responded";
    } else if (params.action === "rereview") {
      found.instruction = String(input.instruction);
      found.requestedRevision = Number(input.requestedRevision);
      found.version = Math.min(found.version + 1, 1000);
      found.response = null;
      found.closing = null;
      found.state = "open";
    } else {
      const accepted = params.action === "accept";
      found.closing = {
        as: accepted ? "accepted" : params.action === "reopen" ? "reopened" : "withdrawn",
        byId: account.id,
        at,
        acceptedRevision: accepted ? Number(input.acceptedRevision) : null,
        rangeHash: accepted && typeof input.rangeHash === "string" ? input.rangeHash : null,
      };
      found.state = found.closing.as;
    }
    found.seq += 1;
    return {
      status: 200,
      body: { outcome: "applied", row_seq: found.seq, version: found.version, state: found.state },
    };
  },
  // SRV-ED-KOM-POTVRDA (D47): the teacher of the work confirms a resolved
  // thread or sends it back with an optional note; the student owner 403,
  // anybody else and an unknown thread 404, a thread that does not wait 409.
  // The fake keeps no kinds, so every resolved thread of a teacher waits.
  "collaboration.comment-confirmation.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const keys = params.action === "confirm" ? ["threadId"] : ["note", "threadId"];
    if (!hasKeys(body, keys)) return { error: "invalid_input" };
    const input = body as { threadId: string; note?: string | null };
    const first = state.comments.find((c) => c.threadId === input.threadId);
    const work = state.works.find((w) => w.documentId === first?.documentId);
    const reader = readerOf(state, work, account);
    if (first === undefined || work === undefined || reader === null) return { error: "not_found" };
    if (reader !== "teacher") return { error: "forbidden" };
    if (
      state.threads.get(first.threadId) !== "resolved" ||
      state.confirmedThreads.has(first.threadId) ||
      first.authorId === work.studentId
    )
      return { error: "conflict" };
    if (params.action === "confirm") {
      state.confirmedThreads.add(first.threadId);
      return { status: 204 };
    }
    if (typeof input.note === "string") {
      state.comments.push({
        id: randomUUID(),
        threadId: first.threadId,
        documentId: work.documentId,
        authorId: account.id,
        body: input.note,
        anchor: null,
        revision: first.revision,
        at: now.toISOString(),
        deletedAt: null,
      });
    }
    state.threads.set(first.threadId, "open");
    return { status: 204 };
  },
  // SRV-ED-KOM-VISE-MJESTA (D56): the teacher of the work adds a further place
  // to a thread a teacher opened; the student owner 403, anybody else, another
  // work and an unknown thread 404; a resolved or general thread, the same
  // place twice and a twenty-first place 409. The fake does not check the
  // anchor against the text.
  "collaboration.comment-place.post": ({ state, account, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!hasKeys(body, ["anchor", "documentId", "threadId"])) return { error: "invalid_input" };
    const input = body as { anchor: Record<string, unknown>; documentId: string; threadId: string };
    const first = state.comments.find((c) => c.threadId === input.threadId);
    const work = state.works.find((w) => w.documentId === first?.documentId);
    const reader = readerOf(state, work, account);
    if (first === undefined || work === undefined || reader === null) return { error: "not_found" };
    if (work.documentId !== input.documentId) return { error: "not_found" };
    if (reader !== "teacher") return { error: "forbidden" };
    const places = state.threadPlaces.get(first.threadId) ?? [];
    const same = (a: unknown) => JSON.stringify(a) === JSON.stringify(input.anchor);
    if (
      state.threads.get(first.threadId) === "resolved" ||
      first.anchor === null ||
      first.authorId === work.studentId ||
      places.length >= 20 ||
      same(first.anchor) ||
      places.some(same)
    )
      return { error: "conflict" };
    state.threadPlaces.set(first.threadId, [...places, input.anchor]);
    return { status: 204 };
  },
  // OC-22: the teacher of the work links a thread a teacher opened, or their own
  // draft, to a criterion of the rubric in force, or removes the link; the student
  // owner 403, anybody else, another work and an unknown thread 404, a criterion
  // out of the version in force 422, a resolved or a student's thread 409.
  "collaboration.comment-criterion.post": ({ state, account, body }) => {
    if (account === null) return { error: "unauthorized" };
    const { criterion, documentId, threadId } = body;
    const first = state.comments.find((c) => c.threadId === threadId);
    const work = state.works.find((w) => w.documentId === documentId);
    const reader = readerOf(state, work, account);
    if (work === undefined || reader === null) return { error: "not_found" };
    if (first === undefined ? !draftThread(state, account, body) : first.documentId !== documentId)
      return { error: "not_found" };
    if (reader !== "teacher") return { error: "forbidden" };
    const title = criterion && titleOf(state, work.assignmentId, criterion.criterionId);
    if (
      title === undefined ||
      (criterion !== null &&
        criterion.rubricVersion !== latestRubricIds(state, work.assignmentId).version)
    )
      return { error: "invalid_input" };
    if (state.threads.get(threadId) === "resolved" || first?.authorId === work.studentId)
      return { error: "conflict" };
    if (criterion === null || title === null) state.threadCriteria.delete(threadId);
    else state.threadCriteria.set(threadId, { ...criterion, title });
    return { status: 204 };
  },
  // ED-OGL-18-MJESTO-SRV: the teacher of the work comments on its title or on a
  // whole node; the student owner and anybody else 403. The fake does not
  // check the quote against the title or the text.
  "collaboration.placed-comment.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === body.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher")
      return { error: "forbidden" };
    const key = requestKeyOf(
      state,
      account.id,
      "collaboration.placed-comment",
      body.requestKey,
      contentOf(body),
    );
    if (key.use === "other") return { error: "conflict" };
    if (key.outcomeId !== null) return { status: 200, body: { id: key.outcomeId } };
    if (body.revision > work.revision) return { error: "invalid_input" };
    const threadId = randomUUID();
    state.comments.push({
      id: randomUUID(),
      threadId,
      documentId: work.documentId,
      authorId: account.id,
      body: body.body,
      anchor: null,
      kind: body.kind ?? null,
      revision: body.revision,
      at: now.toISOString(),
      deletedAt: null,
    });
    state.threads.set(threadId, "open");
    state.threadPlace.set(threadId, body.place);
    key.remember(threadId);
    return { status: 200, body: { id: threadId } };
  },
  // SRV-ED43-DORADA-POSALJI: the next round only when a request was opened or
  // reopened since the previous one; the teacher 403, anybody else 404.
  "collaboration.revision-send.post": ({ state, account, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === body.documentId);
    const reader = readerOf(state, work, account);
    if (work === undefined || reader === null) return { error: "not_found" };
    if (reader !== "owner") return { error: "forbidden" };
    if (work.submittedAt !== null) return { error: "not_allowed" };
    const sends = state.revisionSends.filter((s) => s.documentId === work.documentId);
    const last = sends.at(-1);
    const open = state.revisionRequests.filter(
      (r) => r.documentId === work.documentId && (r.state === "open" || r.state === "reopened"),
    );
    const fresh = open.some(
      (r) => !(r.id in (last?.answered ?? {})) || r.seq > last!.answered[r.id]!,
    );
    if (!fresh || sends.length >= 1000) return { error: "not_allowed" };
    const round = sends.length + 1;
    state.revisionSends.push({
      documentId: work.documentId,
      round,
      message: body.message,
      answered: Object.fromEntries(open.map((r) => [r.id, r.seq])),
    });
    return { status: 200, body: { round } };
  },
  // SRV-ED42-PRIJEDLOZI: a teacher's text suggestions, as the RPCs of
  // 20261220190000: a teacher creates on the current live state, both sides
  // list, only the owner decides, once; anybody else 404.
  "collaboration.suggestions-list.post": ({ state, account, body }) => {
    const read = suggestionsOf(state, account, body.documentId);
    if ("error" in read) return read;
    const suggestions = read.suggestions.map(({ rejectReason: _r, ...view }) => view);
    return { status: 200, body: { suggestions } };
  },
  // E27: the same rows with the reason of a rejected suggestion.
  "collaboration.suggestions-list-reasons.post": ({ state, account, body }) => {
    const read = suggestionsOf(state, account, body.documentId);
    return "error" in read ? read : { status: 200, body: read };
  },
  "collaboration.suggestions.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === body.documentId);
    const reader = readerOf(state, work, account);
    if (work === undefined || reader === null) return { error: "not_found" };
    const key = requestKeyOf(
      state,
      account.id,
      "collaboration.suggestions",
      reader === "teacher" ? body.requestKey : undefined,
      contentOf(body),
    );
    if (key.use === "other") return { error: "conflict" };
    const first = state.suggestions.find((g) => g.suggestionId === key.outcomeId);
    if (first !== undefined)
      return {
        status: 200,
        body: { suggestionId: first.suggestionId, baseHash: first.baseHash },
      };
    const made = makeSuggestion(state, work, account, reader, { ...body, now });
    if ("error" in made) return made;
    state.suggestions.push(made.suggestion);
    key.remember(made.suggestion.suggestionId);
    const { suggestionId, baseHash } = made.suggestion;
    return { status: 200, body: { suggestionId, baseHash } };
  },
  "collaboration.shared-suggestions.post": ({ state, account, body, now }) => {
    const work = state.works.find((w) => w.documentId === body.documentId);
    if (account === null) return { error: "unauthorized" };
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    if (readerOf(state, work, account) !== "teacher") return { error: "forbidden" };
    const named = namedSnapshot(state, work, account);
    if (named === undefined || named.revision !== body.revision) return { error: "conflict" };
    const key = requestKeyOf(
      state,
      account.id,
      "collaboration.suggestions",
      body.requestKey,
      contentOf({ ...body, shareId: named.shareId }),
    );
    if (key.use === "other") return { error: "conflict" };
    const first = state.suggestions.find((s) => s.suggestionId === key.outcomeId);
    if (first !== undefined)
      return { status: 200, body: { suggestionId: first.suggestionId, baseHash: first.baseHash } };
    const result = makeSuggestion(
      state,
      { ...work, live: { json: named.json, token: "" } },
      account,
      "teacher",
      { ...body, now },
    );
    if ("error" in result) return result;
    state.suggestions.push({ ...result.suggestion, revisionShareId: named.shareId });
    const { suggestionId, baseHash } = result.suggestion;
    key.remember(suggestionId);
    return { status: 200, body: { suggestionId, baseHash } };
  },
  "collaboration.suggestion-accept.post": ({ state, account, body, now }) => {
    const decided = decide(state, account, body.suggestionId);
    if (!decided.ok) return { error: decided.error };
    const { suggestion, work } = decided;
    if (work.live === null) return { error: "conflict" };
    const outcome = applySuggestion(JSON.parse(work.live.json) as CanonicalDocument, {
      ...suggestion,
      anchor: suggestion.anchor as Parameters<typeof applySuggestion>[1]["anchor"],
      state: "pending",
    });
    if (!outcome.ok) return { error: "conflict" };
    suggestion.state = "accepted";
    suggestion.decidedWindow = window(now);
    const baseHash = createHash("sha256").update(work.live.json).digest("hex");
    return {
      status: 200,
      body: {
        suggestionId: suggestion.suggestionId,
        state: "accepted",
        baseHash,
        text: outcome.text,
        change: outcome.change,
      },
    };
  },
  // NAS-PROTO-PODRIJETLO-SRV: the fake keeps no evidence revisions, so no
  // acceptance is ever bound to one: the reader gets an empty list, as the
  // server answers for any revision without a binding.
  "collaboration.suggestion-origins.post": ({ state, account, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === body.documentId);
    if (readerOf(state, work, account) === null) return { error: "not_found" };
    return { status: 200, body: { revision: body.revision, ranges: [] } };
  },
  "collaboration.suggestion-reject.post": ({ state, account, body, now }) => {
    // E27: an optional reason under the text rule, checked first as at the edge.
    if (typeof body.reason === "string" && !isOneLine(body.reason)) {
      return { error: "invalid_input" };
    }
    const decided = decide(state, account, body.suggestionId);
    if (!decided.ok) return { error: decided.error };
    decided.suggestion.state = "rejected";
    decided.suggestion.decidedWindow = window(now);
    if (typeof body.reason === "string") decided.suggestion.rejectReason = body.reason;
    return { status: 204 };
  },
};

/** The suggestions of a work as its student owner or a teacher of it reads them. */
function suggestionsOf(state: State, account: Account | null, documentId: string) {
  if (account === null) return { error: "unauthorized" } as const;
  const work = state.works.find((w) => w.documentId === documentId);
  if (work === undefined || readerOf(state, work, account) === null)
    return { error: "not_found" } as const;
  const suggestions = state.suggestions
    .filter(
      (g) =>
        g.documentId === documentId && canReadSharedDiscussion(work, account, g.revisionShareId),
    )
    .map(({ authorId, documentId: _d, threadId: _t, revisionShareId: _s, ...view }) => ({
      ...view,
      isOwn: authorId === account.id,
    }));
  return { suggestions };
}

/**
 * As isSuggestionText: NFC, no control character (a paragraph holds no line
 * break) and no bidi character, so lab gets the 422 the server answers.
 */
const isOneLine = (text: string) =>
  text.normalize("NFC") === text &&
  !/\p{Cc}/u.test(text) &&
  !/[\u202a-\u202e\u2066-\u2069]/u.test(text);

/** The P-03 window of 5 minutes, as list_suggestions answers it. */
type Work = State["works"][number];
type Reader = NonNullable<ReturnType<typeof readerOf>>;

/**
 * A teacher's new suggestion as create_suggestion checks it, not yet stored:
 * the student is 403; a text equal to the quote, not in NFC or with a control
 * or bidi character is 422; a
 * submitted work, a quote that no longer stands and the 500th are 409.
 */
function makeSuggestion(
  state: State,
  work: Work,
  account: Account,
  reader: Reader,
  { anchor, text, now }: { anchor: DevSuggestion["anchor"]; text: string; now: Date },
): { suggestion: DevSuggestion } | { error: "forbidden" | "conflict" | "invalid_input" } {
  if (reader !== "teacher") return { error: "forbidden" };
  if (work.submittedAt !== null || work.live === null) return { error: "conflict" };
  if (text === anchor.quote || !isOneLine(text)) return { error: "invalid_input" };
  const node = liveNodes(work.live.json).find((n) => n.id === anchor.nodeId);
  const nodeText = node?.children.map((c) => c.text).join("") ?? "";
  const stands =
    node !== undefined &&
    nodeText.slice(anchor.startHint, anchor.endHint) === anchor.quote &&
    nodeText.slice(0, anchor.startHint).endsWith(anchor.prefix) &&
    nodeText.startsWith(anchor.suffix, anchor.endHint);
  const held = state.suggestions.filter((g) => g.documentId === work.documentId).length;
  if (!stands || held >= 500) return { error: "conflict" };
  return {
    suggestion: {
      suggestionId: randomUUID(),
      documentId: work.documentId,
      authorId: account.id,
      anchor,
      text,
      baseHash: createHash("sha256").update(work.live.json).digest("hex"),
      state: "pending",
      createdWindow: window(now),
      decidedWindow: null,
    },
  };
}

/** The suggestion written with a comment's thread, on its opening comment only. */
function suggestionOf(state: State, comment: { threadId: string }, own: { threadId: string }[]) {
  if (own.find((o) => o.threadId === comment.threadId) !== comment) return null;
  const found = state.suggestions.find((g) => g.threadId === comment.threadId);
  return found === undefined
    ? null
    : { suggestionId: found.suggestionId, text: found.text, state: found.state };
}

const window = (now: Date) => new Date(Math.floor(now.getTime() / 300_000) * 300_000).toISOString();

type LiveNode = { id: string; children: { text: string }[] };
function liveNodes(json: string): LiveNode[] {
  const nodes = (JSON.parse(json) as { nodes?: unknown }).nodes;
  return Array.isArray(nodes) ? (nodes as LiveNode[]) : [];
}

/** The owner's pending suggestion, as decide_suggestion checks it. */
function decide(state: State, account: Account | null, suggestionId: string) {
  if (account === null) return { ok: false as const, error: "unauthorized" as const };
  const suggestion = state.suggestions.find((g) => g.suggestionId === suggestionId);
  const work = state.works.find((w) => w.documentId === suggestion?.documentId);
  const reader = readerOf(state, work, account);
  if (suggestion === undefined || work === undefined || reader === null) {
    return { ok: false as const, error: "not_found" as const };
  }
  if (reader !== "owner") return { ok: false as const, error: "forbidden" as const };
  if (suggestion.state !== "pending" || work.submittedAt !== null) {
    return { ok: false as const, error: "conflict" as const };
  }
  return { ok: true as const, suggestion: suggestion as DevSuggestion, work };
}
