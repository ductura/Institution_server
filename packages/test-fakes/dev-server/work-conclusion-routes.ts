// SRV-PREDANO-4 on the dev fake server: the mentor's closing review of a work.
// A teacher of the work keeps an own draft and publishes it once the work is
// submitted; the owner student reads only the latest publication (404 before).
// Kept per state, as the working criteria; every text is the caller's own.
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";
import { taughtWork } from "./teacher-routes.ts";

type Conclusion = {
  readonly drafts: Map<string, { text: string; updatedAt: string }>;
  readonly published: Map<string, { text: string; publishedAt: string }>;
};
const CONCLUSIONS = new WeakMap<State, Conclusion>();

function storeOf(state: State): Conclusion {
  let store = CONCLUSIONS.get(state);
  if (store === undefined) {
    store = { drafts: new Map(), published: new Map() };
    CONCLUSIONS.set(state, store);
  }
  return store;
}

function viewOf(store: Conclusion, accountId: string, documentId: string) {
  return {
    draft: store.drafts.get(`${accountId}:${documentId}`) ?? null,
    published: store.published.get(documentId) ?? null,
  };
}

export const WORK_CONCLUSION_HANDLERS: Handlers = {
  "teacher.work-conclusion.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    return { status: 200, body: viewOf(storeOf(state), account.id, params.documentId) };
  },
  "teacher.work-conclusion.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    const store = storeOf(state);
    const key = `${account.id}:${params.documentId}`;
    const text = body.text as string | null;
    if (text === null) store.drafts.delete(key);
    else if (text.trim() === "") return { error: "invalid_input" };
    else store.drafts.set(key, { text, updatedAt: now.toISOString() });
    return { status: 200, body: viewOf(store, account.id, params.documentId) };
  },
  "teacher.work-conclusion-publish.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!taughtWork(state, account, params.documentId)) return { error: "not_found" };
    const store = storeOf(state);
    const draft = store.drafts.get(`${account.id}:${params.documentId}`);
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (draft === undefined || work?.submittedAt == null) return { error: "conflict" };
    if (store.published.get(params.documentId)?.text !== draft.text) {
      store.published.set(params.documentId, { text: draft.text, publishedAt: now.toISOString() });
    }
    return { status: 200, body: viewOf(store, account.id, params.documentId) };
  },
  "student.work-conclusion.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || work.studentId !== account.id) return { error: "not_found" };
    const published = storeOf(state).published.get(work.documentId);
    return published === undefined ? { error: "not_found" } : { status: 200, body: published };
  },
};
