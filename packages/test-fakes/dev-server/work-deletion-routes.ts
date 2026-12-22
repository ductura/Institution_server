// Trash and decided deletion of the dev fake server (ARH-D2, decision D-299): a student puts an own
// draft in the trash and restores it, and asks for the deletion of a submitted work; the
// administrator decides. As on the real server nothing is erased, someone else's work is the same
// 404 as a missing one, and a decided request is 409.
import { randomUUID } from "node:crypto";

import type { Operations } from "../../contracts/index.ts";

import type { Handlers } from "./server.ts";
import type { Account, State } from "./state.ts";

type Draft = Operations["student.trash.get"]["success"]["body"]["drafts"][number];
type Request = Operations["student.deletion-requests.get"]["success"]["body"]["requests"][number];
type Stored = Request & { requesterId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** The deadline of a trashed draft, as in migration 20261226380000. */
const PURGE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

const STORES = new WeakMap<
  State,
  { drafts: (Draft & { ownerId: string })[]; requests: Stored[] }
>();

function storeOf(state: State) {
  let store = STORES.get(state);
  if (store === undefined) {
    store = { drafts: [], requests: [] };
    STORES.set(state, store);
  }
  return store;
}

/** A draft in the trash, for a scenario that needs one. */
export function seedTrashedDraft(state: State, ownerId: string, draft: Draft): void {
  storeOf(state).drafts.push({ ...draft, ownerId });
}

/** A pending deletion request, for a scenario that needs one. */
export function seedDeletionRequest(
  state: State,
  request: { requestId: string; documentId: string; requesterId: string },
): void {
  storeOf(state).requests.push({
    ...request,
    reason: "Testni razlog.",
    state: "pending",
    createdAt: "2026-12-10T09:00:00.000Z",
    decidedAt: null,
  });
}

function ownWork(state: State, account: Account, documentId: string) {
  const id = documentId.toLowerCase();
  return state.works.find((work) => work.documentId === id && work.studentId === account.id);
}

function decide(
  state: State,
  account: Account | null,
  requestId: string,
  to: "approved" | "rejected",
  now: Date,
) {
  if (account === null) return { error: "unauthorized" } as const;
  if (!account.roles.includes("institution_admin")) return { error: "forbidden" } as const;
  if (!UUID.test(requestId)) return { error: "not_found" } as const;
  const found = storeOf(state).requests.find((r) => r.requestId === requestId.toLowerCase());
  if (found === undefined) return { error: "not_found" } as const;
  if (found.state !== "pending") return { error: "conflict" } as const;
  found.state = to;
  found.decidedAt = now.toISOString();
  return null;
}

export const WORK_DELETION_HANDLERS: Handlers = {
  "student.work-trash.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = ownWork(state, account, params.documentId);
    if (work === undefined) return { error: "not_found" };
    if (work.state === "submitted") return { error: "conflict" };
    const { drafts } = storeOf(state);
    const standing = drafts.find((draft) => draft.documentId === work.documentId);
    if (standing !== undefined) {
      return {
        status: 200,
        body: { outcome: "already_trashed", purgeAfter: standing.purgeAfter },
      };
    }
    const purgeAfter = new Date(now.getTime() + PURGE_AFTER_MS).toISOString();
    drafts.unshift({
      documentId: work.documentId,
      ownerId: account.id,
      trashedAt: now.toISOString(),
      purgeAfter,
    });
    return { status: 200, body: { outcome: "trashed", purgeAfter } };
  },
  "student.work-restore.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = ownWork(state, account, params.documentId);
    if (work === undefined) return { error: "not_found" };
    const { drafts } = storeOf(state);
    const index = drafts.findIndex((draft) => draft.documentId === work.documentId);
    const draft = drafts[index];
    if (draft === undefined) return { error: "conflict" };
    if (Date.parse(draft.purgeAfter) <= now.getTime()) return { error: "not_allowed" };
    drafts.splice(index, 1);
    return { status: 200, body: { outcome: "restored" } };
  },
  "student.trash.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const drafts = storeOf(state)
      .drafts.filter((draft) => draft.ownerId === account.id)
      .map(({ documentId, trashedAt, purgeAfter }) => ({ documentId, trashedAt, purgeAfter }));
    return { status: 200, body: { drafts } };
  },
  "student.work-deletion-request.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = ownWork(state, account, params.documentId);
    if (work === undefined) return { error: "not_found" };
    if (work.state !== "submitted") return { error: "conflict" };
    const { requests } = storeOf(state);
    const standing = requests.find(
      (r) => r.documentId === work.documentId && r.state !== "rejected",
    );
    if (standing !== undefined) {
      const outcome = standing.state === "pending" ? "already_pending" : "already_approved";
      return { status: 200, body: { outcome, requestId: standing.requestId } };
    }
    const requestId = randomUUID();
    requests.unshift({
      requestId,
      documentId: work.documentId,
      requesterId: account.id,
      reason: body.reason,
      state: "pending",
      createdAt: now.toISOString(),
      decidedAt: null,
    });
    return { status: 200, body: { outcome: "requested", requestId } };
  },
  "student.deletion-requests.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const requests = storeOf(state)
      .requests.filter((request) => request.requesterId === account.id)
      .map(({ requesterId: _, ...request }) => request);
    return { status: 200, body: { requests } };
  },
  "institution.deletion-requests.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const requests = storeOf(state)
      .requests.filter((request) => request.state === "pending")
      .map(({ state: _, decidedAt: _decidedAt, ...request }) => request)
      .reverse();
    return { status: 200, body: { requests } };
  },
  "institution.deletion-request-approve.post": ({ state, account, params, now }) =>
    decide(state, account, params.requestId, "approved", now) ?? {
      status: 200,
      body: { outcome: "approved" },
    },
  "institution.deletion-request-reject.post": ({ state, account, params, now }) =>
    decide(state, account, params.requestId, "rejected", now) ?? {
      status: 200,
      body: { outcome: "rejected" },
    },
};
