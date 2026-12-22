// SRV-ED-1 on the dev fake server: how often each comment-bank entry of a teacher was used, and the
// revision plans of a work with their steps (NAST-4). The fake keeps both in its state, so a use or
// a step shows in the next read. The rules are the contract's: a plan is confirmed by the teacher of
// the work, a response is the owner's and a decision the teacher's, in turn, and after accepted
// nothing follows. Another's or an unknown work, plan or item is 404. Invented data only.
import {
  REVISION_PLAN_ITEMS_MAX,
  REVISION_PLANS_MAX,
  REVISION_PLAN_STEPS_MAX,
} from "../../../server/contracts/index.ts";

import { bankFor, visibleBankOf } from "./comments-routes.ts";
import { contentOf, requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import { readerOf, type FakeRevisionPlan, type State } from "./state.ts";

/** A use is counted for the one who made it: a co-teacher's never moves the owner's count. */
const useKey = (accountId: string, entryId: string) => `${accountId}:${entryId}`;

const minuteOf = (date: Date): string => `${date.toISOString().slice(0, 16)}:00.000Z`;

/** Fixed and in order, plans and items alike, so a scenario can address what an earlier step wrote. */
const nextId = (state: State) => {
  const n =
    1 + state.revisionPlans.length + state.revisionPlans.reduce((c, p) => c + p.items.length, 0);
  return `e7ed1000-0000-4000-8000-${String(n).padStart(12, "0")}`;
};

const shown = (plan: FakeRevisionPlan, linked = true) => ({
  id: plan.id,
  revision: plan.revision,
  createdAt: plan.createdAt,
  items: plan.items.map(({ threadId, ...item }) => ({
    ...item,
    ...(linked && threadId ? { threadId } : {}),
    steps: [...item.steps],
  })),
});

export const TEACHER_EDITOR_HANDLERS: Handlers = {
  "teacher.comment-bank-usage.get": ({ state, account, header }) => {
    if (account === null) return { error: "unauthorized" };
    const entries = bankFor(state, account, header("prefer")).map((entry) => {
      const uses = state.commentBankUses.get(useKey(account.id, entry.id));
      return {
        id: entry.id,
        useCount: uses?.useCount ?? 0,
        lastUsedAt: uses?.lastUsedAt ?? null,
        createdAt: entry.createdAt,
      };
    });
    entries.sort(
      (a, b) =>
        b.useCount - a.useCount ||
        (b.lastUsedAt ?? "").localeCompare(a.lastUsedAt ?? "") ||
        a.createdAt.localeCompare(b.createdAt),
    );
    return {
      status: 200,
      body: { entries: entries.map(({ createdAt: _createdAt, ...usage }) => usage) },
    };
  },
  "teacher.comment-bank-use.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!visibleBankOf(state, account).some((e) => e.id === params.entryId)) {
      return { error: "not_found" };
    }
    const key = useKey(account.id, params.entryId);
    const useCount = (state.commentBankUses.get(key)?.useCount ?? 0) + 1;
    const lastUsedAt = minuteOf(now);
    state.commentBankUses.set(key, { useCount, lastUsedAt });
    return { status: 200, body: { id: params.entryId, useCount, lastUsedAt } };
  },
  "work.revision-plans.get": ({ state, account, params, header }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) === null) return { error: "not_found" };
    const plans = state.revisionPlans.filter((p) => p.documentId === params.documentId);
    const linked = header("prefer") === "include-plan-sources";
    return {
      status: 200,
      body: {
        ...(linked ? { linked: true as const } : {}),
        plans: plans.map((plan) => shown(plan, linked)),
      },
    };
  },
  "work.revision-plans.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    const key = requestKeyOf(state, account.id, "work.revision-plans.post", body.requestKey, [
      params.documentId,
      ...contentOf(body),
    ]);
    if (key.use === "other") return { error: "invalid_input" };
    const own = state.revisionPlans.filter((p) => p.documentId === params.documentId);
    const first = own.find((p) => p.id === key.outcomeId);
    if (first !== undefined) {
      const items = first.items.map((item) => ({ ...item, steps: [] }));
      return { status: 201, body: shown({ ...first, items }) };
    }
    if (
      body.revision > (work?.revision ?? 0) ||
      body.items.length > REVISION_PLAN_ITEMS_MAX ||
      body.items.some((item) => item.text.trim() === "") ||
      body.items.some((item) => {
        if (!item.threadId) return false;
        const first = state.comments.find(
          (c) => c.threadId === item.threadId && c.documentId === params.documentId,
        );
        return (
          !first ||
          first.deletedAt !== null ||
          !state.accounts.some((a) => a.id === first.authorId && a.roles.includes("teacher")) ||
          (first.revision !== null && first.revision > body.revision) ||
          (first.anchor?.nodeId ?? null) !== (item.nodeId ?? null)
        );
      }) ||
      own.length >= REVISION_PLANS_MAX
    ) {
      return { error: "invalid_input" };
    }
    const plan: FakeRevisionPlan = {
      id: nextId(state),
      documentId: params.documentId,
      revision: body.revision,
      createdAt: minuteOf(now),
      items: [],
    };
    state.revisionPlans.push(plan);
    for (const [at, item] of body.items.entries()) {
      plan.items.push({
        id: nextId(state),
        position: at + 1,
        text: item.text,
        nodeId: item.nodeId ?? null,
        ...(item.threadId ? { threadId: item.threadId } : {}),
        steps: [],
      });
    }
    key.remember(plan.id);
    return { status: 201, body: shown(plan) };
  },
  "work.revision-plan-steps.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    const role = readerOf(state, work, account);
    const plan = state.revisionPlans.find(
      (p) => p.id === params.planId && p.documentId === params.documentId,
    );
    const item = plan?.items.find((i) => i.id === params.itemId);
    const side = body.kind === "response" ? "owner" : "teacher";
    if (role !== side || item === undefined) return { error: "not_found" };
    const response = body.kind === "response";
    const text = body.text ?? null;
    if (
      (response ? body.state !== "revised" && body.state !== "kept" : false) ||
      (!response && body.state !== "accepted" && body.state !== "returned") ||
      (body.state === "accepted" && text !== null) ||
      (body.state === "returned" && text === null) ||
      (text !== null && text.trim() === "")
    ) {
      return { error: "invalid_input" };
    }
    // ARH-S9b: a repeated request answers with the step it wrote, also after later ones.
    const key = requestKeyOf(state, account.id, "work.revision-plan-steps.post", body.requestKey, [
      params.documentId,
      params.planId,
      params.itemId,
      body.kind,
      body.state,
      text,
    ]);
    if (key.use === "other") return { error: "conflict" };
    const written = item.steps.find((s) => String(s.seq) === key.outcomeId);
    if (written !== undefined) return { status: 201, body: written };
    const last = item.steps.at(-1);
    const allowed = response
      ? last === undefined || (last.kind === "decision" && last.state === "returned")
      : last?.kind === "response";
    if (!allowed || item.steps.length >= REVISION_PLAN_STEPS_MAX) return { error: "conflict" };
    const step = {
      seq: item.steps.length + 1,
      kind: body.kind,
      state: body.state,
      text,
      createdAt: minuteOf(now),
    };
    item.steps.push(step);
    key.remember(String(step.seq));
    return { status: 201, body: step };
  },
};
