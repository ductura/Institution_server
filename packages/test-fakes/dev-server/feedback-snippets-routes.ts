// POST-SRV-PREDLOSCI-KOMENTARA in the dev fake: a teacher's feedback snippets, short texts kept
// for reuse in feedback. The fake keeps them in its state, so an add is visible in the next list.
// Shared snippets of co-teachers are not modelled: the list holds the caller's own only. A
// non-teacher is 403 on the collection and 404 on an item, as the contract says. Invented data only.
import { FEEDBACK_SNIPPET_MAX_COUNT } from "../../../server/contracts/index.ts";

import type { Handlers } from "./server.ts";
import type { Account, FakeFeedbackSnippet } from "./state.ts";

const isTeacher = (account: Account) => account.roles.includes("teacher");

const shown = ({ ownerId: _ownerId, ...snippet }: FakeFeedbackSnippet) => ({
  ...snippet,
  mine: true,
});

/** Fixed and in order, so a scenario can address what an earlier step wrote. */
const idOf = (n: number) => `d2071000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const FEEDBACK_SNIPPET_HANDLERS: Handlers = {
  "teacher.feedback-snippets.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    if (!isTeacher(account)) return { error: "forbidden" };
    const snippets = state.feedbackSnippets
      .filter((s) => s.ownerId === account.id)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
      .map(shown);
    return { status: 200, body: { snippets } };
  },
  "teacher.feedback-snippets.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!isTeacher(account)) return { error: "forbidden" };
    const own = state.feedbackSnippets.filter((s) => s.ownerId === account.id);
    if (own.length >= FEEDBACK_SNIPPET_MAX_COUNT) return { error: "conflict" };
    const at = now.toISOString();
    const snippet: FakeFeedbackSnippet = {
      id: idOf(state.feedbackSnippets.length + 1),
      ownerId: account.id,
      text: body.text,
      sharedCourseId: body.sharedCourseId ?? null,
      createdAt: at,
      updatedAt: at,
    };
    state.feedbackSnippets.push(snippet);
    return { status: 201, body: shown(snippet) };
  },
  "teacher.feedback-snippets.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const snippet = state.feedbackSnippets.find(
      (s) => s.id === params.snippetId && s.ownerId === account.id,
    );
    if (!isTeacher(account) || snippet === undefined) return { error: "not_found" };
    snippet.text = body.text;
    snippet.sharedCourseId = body.sharedCourseId ?? null;
    snippet.updatedAt = now.toISOString();
    return { status: 200, body: shown(snippet) };
  },
  "teacher.feedback-snippets.delete": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const at = state.feedbackSnippets.findIndex(
      (s) => s.id === params.snippetId && s.ownerId === account.id,
    );
    if (!isTeacher(account) || at === -1) return { error: "not_found" };
    state.feedbackSnippets.splice(at, 1);
    return { status: 204 };
  },
};
