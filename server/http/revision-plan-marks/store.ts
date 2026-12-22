// SRV-PLAN-DORADE (Ductus#2071): the SQL of work.marked-revision-plans.post,
// work.revision-plan-marks.get and work.revision-plan-review.post, and how a
// row of the SECURITY DEFINER functions (migration 20261223670000) becomes the
// answer. The database decides who may, which request may be marked and
// whether a review opens a round; this only shapes the call. A row that is not
// what the functions return is "unavailable", never a guess.
import type { ActorTransaction } from "../../database/index.ts";

type Row = Record<string, unknown>;

export type Label = "content" | "structure" | "sources" | "language" | "formatting";
export type Priority = "required" | "recommended" | "optional";

export type MarkedItemInput = {
  text: string;
  nodeId?: string | null;
  requestId?: string | null;
  label: Label;
  priority: Priority;
};

export type MarkedItem = {
  id: string;
  position: number;
  text: string;
  nodeId: string | null;
  requestId: string | null;
  label: Label;
  priority: Priority;
};
export type MarkedPlan = { id: string; revision: number; createdAt: string; items: MarkedItem[] };
export type Mark = {
  planId: string;
  itemId: string;
  requestId: string | null;
  label: Label;
  priority: Priority;
};
export type Review = { planId: string; round: number; requestedAt: string };

export type Refusal = { status: "unauthenticated" | "not_found" | "conflict" | "invalid_input" };
export type Unavailable = { status: "unavailable" };

const CREATE = `SELECT plan_id AS "planId", plan_minute AS "planAt", item_id AS "itemId",
    item_position AS position
  FROM collaboration.create_marked_revision_plan($1, $2::bigint, $3::jsonb)`;
const CREATE_WITH_KEY = `SELECT plan_id AS "planId", plan_minute AS "planAt", item_id AS "itemId",
    item_position AS position
  FROM collaboration.create_marked_revision_plan_with_key($1, $2::uuid, $3::bigint, $4::jsonb)`;
const MARKS = `SELECT plan_id AS "planId", item_id AS "itemId", request_id AS "requestId", label, priority
  FROM collaboration.list_revision_plan_marks($1)`;
const REVIEWS = `SELECT plan_id AS "planId", round, review_minute AS "reviewAt"
  FROM collaboration.list_revision_plan_reviews($1)`;
const REVIEW = `SELECT round, review_minute AS "reviewAt"
  FROM collaboration.request_revision_plan_review($1, $2::uuid, $3)`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const LABELS: ReadonlySet<unknown> = new Set([
  "content",
  "structure",
  "sources",
  "language",
  "formatting",
]);
const PRIORITIES: ReadonlySet<unknown> = new Set(["required", "recommended", "optional"]);
const REFUSALS = new Map<string, Refusal["status"]>([
  ["ZD401", "unauthenticated"],
  // No relation, the other side, an unknown work or plan: the same 404 (C-23).
  ["ZD403", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid_input"],
]);

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

/** The refusal a database error stands for, or null when it is not one of the closed codes. */
export function refusalOf(thrown: unknown): Refusal | null {
  const code = codeOf(thrown);
  const status = typeof code === "string" ? REFUSALS.get(code) : undefined;
  return status === undefined ? null : { status };
}

function minuteOf(value: unknown): string | null {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return null;
  return value.getTime() % 60_000 === 0 ? value.toISOString() : null;
}

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isRound = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 1000;

/** One mark row, or null when it is not what list_revision_plan_marks returns. */
export function markOf(row: Row): Mark | null {
  const { planId, itemId, requestId, label, priority } = row;
  if (
    !isUuid(planId) ||
    !isUuid(itemId) ||
    (requestId !== null && !isUuid(requestId)) ||
    !LABELS.has(label) ||
    !PRIORITIES.has(priority)
  ) {
    return null;
  }
  return {
    planId,
    itemId,
    requestId: requestId as string | null,
    label: label as Label,
    priority: priority as Priority,
  };
}

/** One review row, or null when it is not what list_revision_plan_reviews returns. */
export function reviewOf(row: Row, planId: unknown = row.planId): Review | null {
  const requestedAt = minuteOf(row.reviewAt);
  if (!isUuid(planId) || !isRound(row.round) || requestedAt === null) return null;
  return { planId, round: row.round, requestedAt };
}

/** The new plan with its marks, from the rows of create_marked_revision_plan and the input in order. */
export function planOf(
  rows: readonly Row[],
  revision: number,
  input: readonly MarkedItemInput[],
): MarkedPlan | null {
  const planId = rows[0]?.planId;
  const createdAt = minuteOf(rows[0]?.planAt);
  if (rows.length !== input.length || !isUuid(planId) || createdAt === null) return null;
  const items: MarkedItem[] = [];
  for (const [index, row] of rows.entries()) {
    const given = input[index]!;
    if (row.planId !== planId || !isUuid(row.itemId) || row.position !== index + 1) return null;
    items.push({
      id: row.itemId,
      position: index + 1,
      text: given.text,
      nodeId: given.nodeId ?? null,
      requestId: given.requestId ?? null,
      label: given.label,
      priority: given.priority,
    });
  }
  return { id: planId, revision, createdAt, items };
}

export async function createMarkedPlan(
  tx: ActorTransaction,
  documentId: string,
  revision: number,
  input: readonly MarkedItemInput[],
  requestKey?: string,
): Promise<{ status: "ok"; plan: MarkedPlan } | Unavailable> {
  const payload = JSON.stringify(
    input.map((item) => ({
      text: item.text,
      nodeId: item.nodeId ?? null,
      requestId: item.requestId ?? null,
      label: item.label,
      priority: item.priority,
    })),
  );
  const { rows } =
    requestKey === undefined
      ? await tx.query<Row>(CREATE, [documentId, revision, payload])
      : await tx.query<Row>(CREATE_WITH_KEY, [documentId, requestKey, revision, payload]);
  const plan = planOf(rows, revision, input);
  return plan === null ? { status: "unavailable" } : { status: "ok", plan };
}

export async function readMarks(
  tx: ActorTransaction,
  documentId: string,
): Promise<{ status: "ok"; marks: Mark[]; reviews: Review[] } | Unavailable> {
  const marked = await tx.query<Row>(MARKS, [documentId]);
  const reviewed = await tx.query<Row>(REVIEWS, [documentId]);
  const marks: Mark[] = [];
  for (const row of marked.rows) {
    const mark = markOf(row);
    if (mark === null) return { status: "unavailable" };
    marks.push(mark);
  }
  const reviews: Review[] = [];
  for (const row of reviewed.rows) {
    const review = reviewOf(row);
    if (review === null) return { status: "unavailable" };
    reviews.push(review);
  }
  return { status: "ok", marks, reviews };
}

export async function requestReview(
  tx: ActorTransaction,
  documentId: string,
  planId: string,
  message: string | null,
): Promise<{ status: "ok"; review: Review } | Unavailable> {
  const { rows } = await tx.query<Row>(REVIEW, [documentId, planId, message]);
  const review = rows.length === 1 ? reviewOf(rows[0]!, planId) : null;
  return review === null ? { status: "unavailable" } : { status: "ok", review };
}
