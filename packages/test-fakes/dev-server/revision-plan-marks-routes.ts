// SRV-PLAN-DORADE in the dev fake: the marks of a revision plan and the student's
// request for a new review, as the functions of 20261223670000 answer. A marked
// plan is the fake's own plan (work.revision-plans.post of teacher-editor-routes.ts)
// with a label, a priority and optionally an open or reopened revision request of
// the same work per item; the review is the fake's revision send itself
// (collaboration.revision-send.post), so it opens the same next round under the
// same rule. Another's work, the other side and an unknown plan are 404. The marks
// and reviews live beside the state, never in a view of the work. Invented data only.
import type { Operations } from "../../contracts/index.ts";
import { COLLABORATION_HANDLERS } from "./collaboration-routes.ts";
import { contentOf, requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import { readerOf, type State } from "./state.ts";
import { TEACHER_EDITOR_HANDLERS } from "./teacher-editor-routes.ts";

type Mark = {
  planId: string;
  itemId: string;
  requestId: string | null;
  label: string;
  priority: string;
};
type Review = { planId: string; round: number; requestedAt: string };
type Ledger = { marks: Mark[]; reviews: Review[] };

/** Per state: the marks and reviews of every work, in the order they were added. */
const LEDGERS = new WeakMap<State, Ledger>();

function ledgerOf(state: State): Ledger {
  if (!LEDGERS.has(state)) LEDGERS.set(state, { marks: [], reviews: [] });
  return LEDGERS.get(state)!;
}

const minuteOf = (date: Date): string => `${date.toISOString().slice(0, 16)}:00.000Z`;

type Plan = { id: string; revision: number; createdAt: string; items: { id: string }[] };
type PlanReply = { status?: number; error?: string; body?: Plan };
type MarkedPlans = Operations["work.marked-revision-plans.post"];

/** The answer to a marked plan: the sent items with the ids and marks kept for them. */
function markedPlan(
  plan: Plan,
  body: MarkedPlans["body"],
  ledger: Ledger,
): MarkedPlans["success"]["body"] {
  return {
    id: plan.id,
    revision: plan.revision,
    createdAt: plan.createdAt,
    items: body.items.map((item, at) => ({
      id: plan.items[at]!.id,
      position: at + 1,
      text: item.text,
      nodeId: item.nodeId ?? null,
      requestId: ledger.marks.find((m) => m.itemId === plan.items[at]!.id)?.requestId ?? null,
      label: item.label,
      priority: item.priority,
    })),
  };
}

export const REVISION_PLAN_MARK_HANDLERS: Handlers = {
  "work.marked-revision-plans.post": (ctx) => {
    const { state, account, params, body } = ctx;
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    const key = requestKeyOf(
      state,
      account.id,
      "work.marked-revision-plans.post",
      body.requestKey,
      [params.documentId, ...contentOf(body)],
    );
    if (key.use === "other") return { error: "invalid_input" };
    const first = state.revisionPlans.find((p) => p.id === key.outcomeId);
    if (first !== undefined) return { status: 201, body: markedPlan(first, body, ledgerOf(state)) };
    const named = body.items.flatMap((item) => (item.requestId ? [item.requestId] : []));
    const open = (id: string) =>
      state.revisionRequests.some(
        (r) =>
          r.id === id &&
          r.documentId === params.documentId &&
          (r.state === "open" || r.state === "reopened"),
      );
    if (new Set(named).size !== named.length || !named.every(open)) {
      return { error: "invalid_input" };
    }
    const create = TEACHER_EDITOR_HANDLERS["work.revision-plans.post"]!;
    const items = body.items.map((item) =>
      item.nodeId === undefined ? { text: item.text } : { text: item.text, nodeId: item.nodeId },
    );
    const reply = create({
      ...ctx,
      body: { revision: body.revision, items },
    } as never) as PlanReply;
    if (reply.error !== undefined || reply.body === undefined) {
      return { error: reply.error === "not_found" ? "not_found" : "invalid_input" };
    }
    const plan = reply.body;
    const ledger = ledgerOf(state);
    for (const [at, item] of body.items.entries()) {
      ledger.marks.push({
        planId: plan.id,
        itemId: plan.items[at]!.id,
        requestId: item.requestId ?? null,
        label: item.label,
        priority: item.priority,
      });
    }
    key.remember(plan.id);
    return { status: 201, body: markedPlan(plan, body, ledger) };
  },
  "work.revision-plan-marks.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) === null) return { error: "not_found" };
    const plans = new Set(
      state.revisionPlans.filter((p) => p.documentId === params.documentId).map((p) => p.id),
    );
    const ledger = ledgerOf(state);
    return {
      status: 200,
      body: {
        marks: ledger.marks.filter((m) => plans.has(m.planId)),
        reviews: ledger.reviews.filter((r) => plans.has(r.planId)),
      },
    };
  },
  "work.revision-plan-review.post": (ctx) => {
    const { state, account, params, body, now } = ctx;
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "owner") return { error: "not_found" };
    const plans = state.revisionPlans.filter((p) => p.documentId === params.documentId);
    if (!plans.some((p) => p.id === params.planId)) return { error: "not_found" };
    const ledger = ledgerOf(state);
    if (
      plans.at(-1)?.id !== params.planId ||
      ledger.reviews.some((r) => r.planId === params.planId)
    ) {
      return { error: "conflict" };
    }
    const send = COLLABORATION_HANDLERS["collaboration.revision-send.post"]!;
    const reply = send({
      ...ctx,
      body: { documentId: params.documentId, message: body.message },
    } as never) as { error?: string; body?: { round: number } };
    if (reply.error !== undefined || reply.body === undefined) {
      return { error: reply.error === "not_allowed" ? "conflict" : "not_found" };
    }
    const review = { planId: params.planId, round: reply.body.round, requestedAt: minuteOf(now) };
    ledger.reviews.push(review);
    return { status: 201, body: review };
  },
};
