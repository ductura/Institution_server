// SRV-PREDANO-4 on the dev fake server: the mentor's closing review of a work.
// A teacher of the work keeps an own draft and publishes it once the work is
// submitted; the owner student reads only the latest publication (404 before).
// Kept per state, as the working criteria; every text is the caller's own.
// SRV-PREDANO-6: the draft has a revision (one counter per state, never repeated),
// a locked save and a publication name the revision they act on (409 otherwise),
// a publication is an immutable package (id, version, SHA-256 of the text) and the
// same revision again answers the same package; the export gives only the
// published fields of the latest package.
// ED-PREDANO-STUDENT-OSVRT-SRV: a teacher withdraws the package they were shown; nothing is
// published after it, the versions go on, and a draft published before it takes a new revision.
import { createHash, randomUUID } from "node:crypto";

import type { Operations } from "../../contracts/index.ts";
import type { Handlers } from "./server.ts";
import type { Account, State } from "./state.ts";
import { taughtWork } from "./teacher-routes.ts";
import { liveSubmission, submissionChanged } from "./work-rubric-routes.ts";

type Draft = { text: string; rev: number; updatedAt: string };
/** The package each draft revision was published as (made or reused), by `${account}:${document}`. */
type Published = Map<string, { rev: number; packageId: string }>;
type Package = {
  readonly id: string;
  readonly version: number;
  readonly text: string;
  readonly publishedAt: string;
  readonly contentSha256: string;
  /** The author and draft revision it was published from (null: the unlocked route). */
  readonly from: string | null;
};
type Conclusion = {
  readonly drafts: Map<string, Draft>;
  /** The packages of each work, oldest first; the last one is the publication shown. */
  readonly packages: Map<string, Package[]>;
  readonly publishedAs: Published;
  /** The works whose latest package is withdrawn. */
  readonly withdrawn: Set<string>;
  nextRev: number;
};
const CONCLUSIONS = new WeakMap<State, Conclusion>();
const EXPORT_FORMAT = "ductura.work-conclusion.v1" as const;

function storeOf(state: State): Conclusion {
  let store = CONCLUSIONS.get(state);
  if (store === undefined) {
    store = {
      drafts: new Map(),
      packages: new Map(),
      publishedAs: new Map(),
      withdrawn: new Set(),
      nextRev: 1,
    };
    CONCLUSIONS.set(state, store);
  }
  return store;
}

const latestOf = (store: Conclusion, documentId: string): Package | null =>
  store.withdrawn.has(documentId) ? null : (store.packages.get(documentId)?.at(-1) ?? null);

function viewOf(store: Conclusion, accountId: string, documentId: string) {
  const draft = store.drafts.get(`${accountId}:${documentId}`);
  const latest = latestOf(store, documentId);
  return {
    draft: draft === undefined ? null : { text: draft.text, updatedAt: draft.updatedAt },
    published: latest === null ? null : { text: latest.text, publishedAt: latest.publishedAt },
  };
}

const packageBody = (p: Package) => ({
  id: p.id,
  version: p.version,
  text: p.text,
  publishedAt: p.publishedAt,
  contentSha256: p.contentSha256,
});

function stateOf(store: Conclusion, accountId: string, documentId: string) {
  const draft = store.drafts.get(`${accountId}:${documentId}`);
  const latest = latestOf(store, documentId);
  return {
    draft: draft === undefined ? null : { ...draft },
    published: latest === null ? null : packageBody(latest),
  };
}

function setDraft(store: Conclusion, key: string, text: string, now: Date): void {
  store.drafts.set(key, { text, rev: store.nextRev++, updatedAt: now.toISOString() });
}

/** Appends a package of the text, unless it is the published one already; answers the package. */
function publishText(
  store: Conclusion,
  documentId: string,
  text: string,
  from: string | null,
  now: Date,
  id: string = randomUUID(),
): Package {
  const list = store.packages.get(documentId) ?? [];
  const latest = latestOf(store, documentId);
  if (latest?.text === text) return latest;
  const made: Package = {
    id,
    version: list.length + 1,
    text,
    publishedAt: now.toISOString(),
    contentSha256: createHash("sha256").update(text, "utf8").digest("hex"),
    from,
  };
  store.packages.set(documentId, [...list, made]);
  store.withdrawn.delete(documentId);
  return made;
}

/** A published review whose package has a known id, for a scenario that has to name it. */
export function seedConclusionPackage(state: State, documentId: string, id: string): void {
  publishText(storeOf(state), documentId, "Osvrt recenzenta.", null, new Date(), id);
}

function exportOf(documentId: string, p: Package) {
  return {
    status: 200 as const,
    headers: { "content-disposition": `attachment; filename="zavrsni-osvrt-v${p.version}.json"` },
    body: {
      format: EXPORT_FORMAT,
      documentId,
      packageId: p.id,
      version: p.version,
      text: p.text,
      publishedAt: p.publishedAt,
      contentSha256: p.contentSha256,
    },
  };
}

function publishDraft(state: State, accountId: string, documentId: string, now: Date) {
  const store = storeOf(state);
  const draft = store.drafts.get(`${accountId}:${documentId}`);
  const work = state.works.find((w) => w.documentId === documentId);
  if (draft === undefined || work?.submittedAt == null) return { error: "conflict" as const };
  publishText(store, documentId, draft.text, null, now);
  return { status: 200 as const, body: viewOf(store, accountId, documentId) };
}

function saveConclusion(
  state: State,
  account: Account | null,
  params: { documentId: string },
  body: Operations["teacher.work-conclusion.put"]["body"],
  now: Date,
) {
  if (account === null) return { error: "unauthorized" as const };
  if (!taughtWork(state, account, params.documentId)) return { error: "not_found" as const };
  const store = storeOf(state);
  const key = `${account.id}:${params.documentId}`;
  const text = body.text as string | null;
  if (text === null) store.drafts.delete(key);
  else if (text.trim() === "") return { error: "invalid_input" as const };
  else setDraft(store, key, text, now);
  return { status: 200 as const, body: viewOf(store, account.id, params.documentId) };
}

export const WORK_CONCLUSION_HANDLERS: Handlers = {
  "teacher.work-conclusion.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    return { status: 200, body: viewOf(storeOf(state), account.id, params.documentId) };
  },
  "teacher.work-conclusion.put": ({ state, account, params, body, now }) =>
    saveConclusion(state, account, params, body, now),
  "teacher.work-conclusion-for-submission.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    if (submissionChanged(state, params.documentId, body.expectedSubmissionId)) {
      return { error: "conflict" };
    }
    return saveConclusion(state, account, params, body, now);
  },
  "teacher.work-conclusion-publish.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    return publishDraft(state, account.id, params.documentId, now);
  },
  "teacher.work-conclusion-publish-for-submission.post": ({
    state,
    account,
    params,
    body,
    now,
  }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    if (body.expectedSubmissionId !== liveSubmission(state, params.documentId)) {
      return { error: "conflict" };
    }
    return publishDraft(state, account.id, params.documentId, now);
  },
  "student.work-conclusion.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || work.studentId !== account.id) return { error: "not_found" };
    const latest = latestOf(storeOf(state), work.documentId);
    return latest === null
      ? { error: "not_found" }
      : { status: 200, body: { text: latest.text, publishedAt: latest.publishedAt } };
  },
  "teacher.work-conclusion-draft.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    return { status: 200, body: stateOf(storeOf(state), account.id, params.documentId) };
  },
  "teacher.work-conclusion-draft.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    if (submissionChanged(state, params.documentId, body.expectedSubmissionId)) {
      return { error: "conflict" };
    }
    const store = storeOf(state);
    const key = `${account.id}:${params.documentId}`;
    const text = body.text as string | null;
    if (text !== null && text.trim() === "") return { error: "invalid_input" };
    if ((store.drafts.get(key)?.rev ?? null) !== body.rev) return { error: "conflict" };
    if (text === null) store.drafts.delete(key);
    else setDraft(store, key, text, now);
    return { status: 200, body: stateOf(store, account.id, params.documentId) };
  },
  "teacher.work-conclusion-packages.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    if (submissionChanged(state, params.documentId, body.expectedSubmissionId)) {
      return { error: "conflict" };
    }
    const store = storeOf(state);
    const draft = store.drafts.get(`${account.id}:${params.documentId}`);
    if (draft === undefined || draft.rev !== body.rev) return { error: "conflict" };
    const key = `${account.id}:${params.documentId}`;
    const remembered = store.publishedAs.get(key);
    let made =
      remembered?.rev === draft.rev
        ? store.packages.get(params.documentId)?.find((p) => p.id === remembered.packageId)
        : undefined;
    if (made === undefined) {
      const work = state.works.find((w) => w.documentId === params.documentId);
      if (work?.submittedAt == null) return { error: "conflict" };
      made = publishText(store, params.documentId, draft.text, `${account.id}:${draft.rev}`, now);
      store.publishedAs.set(key, { rev: draft.rev, packageId: made.id });
    }
    const latest = latestOf(store, params.documentId)!;
    return {
      status: 200,
      body: { draft: { ...draft }, published: packageBody(latest), package: packageBody(made) },
    };
  },
  "teacher.work-conclusion-withdraw.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    const store = storeOf(state);
    const last = store.packages.get(params.documentId)?.at(-1);
    if (last?.id !== body.expectedPackageId.toLowerCase()) return { error: "conflict" };
    if (!store.withdrawn.has(params.documentId)) {
      store.withdrawn.add(params.documentId);
      for (const [key, draft] of store.drafts) {
        const published = store.publishedAs.get(key);
        if (!key.endsWith(`:${params.documentId}`) || published?.rev !== draft.rev) continue;
        store.publishedAs.delete(key);
        store.drafts.set(key, { ...draft, rev: store.nextRev++ });
      }
    }
    return { status: 200, body: stateOf(store, account.id, params.documentId) };
  },
  "teacher.work-conclusion-export.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    const latest = latestOf(storeOf(state), params.documentId);
    return latest === null ? { error: "not_found" } : exportOf(params.documentId, latest);
  },
  "student.work-conclusion-export.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || work.studentId !== account.id) return { error: "not_found" };
    const latest = latestOf(storeOf(state), work.documentId);
    return latest === null ? { error: "not_found" } : exportOf(work.documentId, latest);
  },
};
