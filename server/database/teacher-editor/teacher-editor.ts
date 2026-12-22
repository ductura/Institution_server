// SRV-ED-1 (Ductus#2071): the teacher editor's server state. Who asks comes only
// from the session token bound into withActor; the functions of collaboration
// decide access (the template's author; the teacher of the work or the student
// who owns it), answer for another's as for a missing one (ZD403, C-23) and
// refuse a step out of order with ZD409. Nothing here updates or deletes a
// plan: a plan, an item and a step are only added.
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type TemplateUsage = {
  readonly id: string;
  readonly useCount: number;
  /** A whole UTC minute (D-24); null for a template never used. */
  readonly lastUsedAt: string | null;
};
export type StepKind = "response" | "decision";
export type StepState = "revised" | "kept" | "accepted" | "returned";
export type RevisionPlanStep = {
  readonly seq: number;
  readonly kind: StepKind;
  readonly state: StepState;
  readonly text: string | null;
  readonly createdAt: string;
};
export type RevisionPlanItem = {
  readonly id: string;
  readonly position: number;
  readonly text: string;
  readonly nodeId: string | null;
  readonly threadId?: string;
  readonly steps: readonly RevisionPlanStep[];
};
export type RevisionPlan = {
  readonly id: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly items: readonly RevisionPlanItem[];
};
export type PlanItemInput = {
  readonly text: string;
  readonly nodeId?: string | null;
  readonly threadId?: string;
};
export type StepInput = {
  readonly kind: StepKind;
  readonly state: StepState;
  readonly text?: string | null;
};

type Refusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid_input" | "conflict";
};
type Answer<K extends string, T> =
  | ({ readonly status: "ok" } & { readonly [P in K]: T })
  | Refusal
  | { readonly status: "unavailable" };
export type UsageListAnswer = Answer<"entries", readonly TemplateUsage[]>;
export type UseAnswer = Answer<"entry", TemplateUsage>;
export type PlansAnswer = Answer<"plans", readonly RevisionPlan[]>;
export type PlanAnswer = Answer<"plan", RevisionPlan>;
export type StepAnswer = Answer<"step", RevisionPlanStep>;

export type TeacherEditorStore = {
  /** The counts of the own entries. */
  usage(token: string): Promise<UsageListAnswer>;
  /** The counts of the own entries and of the ones co-teachers share with the caller. */
  bankUsage(token: string): Promise<UsageListAnswer>;
  recordUse(token: string, templateId: string): Promise<UseAnswer>;
  plans(token: string, documentId: string): Promise<PlansAnswer>;
  createPlan(
    token: string,
    documentId: string,
    revision: number,
    items: readonly PlanItemInput[],
    /** The same key answers the first plan again, without a second one. */
    requestKey?: string,
  ): Promise<PlanAnswer>;
  addStep(
    token: string,
    documentId: string,
    planId: string,
    itemId: string,
    input: StepInput,
    /** ARH-S9b: the key of one press of the button, in lower case; absent means a new request. */
    requestKey?: string,
  ): Promise<StepAnswer>;
};

type Row = Record<string, unknown>;

const USAGE = `SELECT template_id AS id, uses, last_used_minute AS "lastUsedAt"
  FROM collaboration.list_comment_template_usage()`;
const BANK_USAGE = `SELECT template_id AS id, uses, last_used_minute AS "lastUsedAt"
  FROM collaboration.list_comment_bank_usage()`;
const USE = `SELECT uses, last_used_minute AS "lastUsedAt"
  FROM collaboration.record_comment_template_use($1::uuid)`;
const PLANS = `SELECT plan_id AS "planId", plan_revision::text AS revision, plan_minute AS "planAt",
    item_id AS "itemId", item_position AS position, item_body AS "itemText", item_node AS "nodeId", source_thread AS "threadId",
    step_seq AS seq, step_kind AS "stepKind", step_state AS "stepState", step_body AS "stepText",
    step_minute AS "stepAt"
  FROM collaboration.list_revision_plans_v2($1)`;
const CREATE = `SELECT plan_id AS "planId", plan_minute AS "planAt", item_id AS "itemId",
    item_position AS position
  FROM collaboration.create_revision_plan($1, $2::bigint, $3::jsonb)`;
const CREATE_WITH_KEY = `SELECT plan_id AS "planId", plan_minute AS "planAt", item_id AS "itemId",
    item_position AS position
  FROM collaboration.create_revision_plan_with_key($1, $2::uuid, $3::bigint, $4::jsonb)`;
const STEP = `SELECT step_seq AS seq, step_minute AS "stepAt"
  FROM collaboration.add_revision_plan_step($1, $2::uuid, $3::uuid, $4, $5, $6)`;
const STEP_WITH_KEY = `SELECT step_seq AS seq, step_minute AS "stepAt"
  FROM collaboration.add_revision_plan_step_with_key($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7)`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const REVISION = /^[1-9][0-9]{0,15}$/u;
const REFUSALS = new Map<string, Refusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid_input"],
]);
const STEP_KINDS: ReadonlySet<unknown> = new Set(["response", "decision"]);
const STEP_STATES: Readonly<Record<StepKind, ReadonlySet<unknown>>> = {
  response: new Set(["revised", "kept"]),
  decision: new Set(["accepted", "returned"]),
};

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusalOf(thrown: unknown): Refusal | null {
  const code = codeOf(thrown);
  const status = typeof code === "string" ? REFUSALS.get(code) : undefined;
  return status === undefined ? null : { status };
}

function minuteOf(value: unknown): string | null {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return null;
  return value.getTime() % 60_000 === 0 ? value.toISOString() : null;
}

const isUses = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647;

/** One usage row, or null if it is not what the functions return (a count without a time and the reverse included). */
export function usageOf(row: Row | undefined, id: unknown): TemplateUsage | null {
  if (row === undefined || typeof id !== "string" || !UUID.test(id) || !isUses(row.uses)) {
    return null;
  }
  const lastUsedAt = row.lastUsedAt === null ? null : minuteOf(row.lastUsedAt);
  if ((lastUsedAt === null) !== (row.uses === 0)) return null;
  return { id, useCount: row.uses, lastUsedAt };
}

function stepOf(row: Row): RevisionPlanStep | null {
  const { seq, stepKind, stepState, stepText } = row;
  const createdAt = minuteOf(row.stepAt);
  if (
    typeof seq !== "number" ||
    !Number.isInteger(seq) ||
    seq < 1 ||
    !STEP_KINDS.has(stepKind) ||
    !STEP_STATES[stepKind as StepKind].has(stepState) ||
    (stepText !== null && typeof stepText !== "string") ||
    createdAt === null
  ) {
    return null;
  }
  return {
    seq,
    kind: stepKind as StepKind,
    state: stepState as StepState,
    text: stepText as string | null,
    createdAt,
  };
}

/** The rows of the list grouped by plan and item in the order the function gives them, or null if any row is not what it returns. */
export function plansOf(rows: readonly Row[]): RevisionPlan[] | null {
  const plans: { id: string; revision: number; createdAt: string; items: RevisionPlanItem[] }[] =
    [];
  const items = new Map<string, { steps: RevisionPlanStep[] }>();
  for (const row of rows) {
    const { planId, revision, itemId, position, itemText, nodeId, threadId } = row;
    const planAt = minuteOf(row.planAt);
    if (
      typeof planId !== "string" ||
      !UUID.test(planId) ||
      typeof revision !== "string" ||
      !REVISION.test(revision) ||
      !Number.isSafeInteger(Number(revision)) ||
      planAt === null ||
      typeof itemId !== "string" ||
      !UUID.test(itemId) ||
      typeof position !== "number" ||
      typeof itemText !== "string" ||
      (threadId != null && (typeof threadId !== "string" || !UUID.test(threadId))) ||
      (nodeId !== null && typeof nodeId !== "string")
    ) {
      return null;
    }
    let plan = plans.at(-1);
    if (plan?.id !== planId) {
      if (plans.some((known) => known.id === planId)) return null;
      plan = { id: planId, revision: Number(revision), createdAt: planAt, items: [] };
      plans.push(plan);
    }
    let item = items.get(itemId);
    if (item === undefined) {
      const steps: RevisionPlanStep[] = [];
      item = { steps };
      items.set(itemId, item);
      plan.items.push({
        id: itemId,
        position,
        text: itemText,
        nodeId: nodeId as string | null,
        ...(threadId == null ? {} : { threadId }),
        steps,
      });
    } else if (plan.items.at(-1)?.id !== itemId) {
      return null;
    }
    if (row.seq !== null) {
      const step = stepOf(row);
      if (step === null) return null;
      item.steps.push(step);
    }
  }
  return plans;
}

async function guarded<T>(work: () => Promise<T>): Promise<T | Refusal> {
  try {
    return await work();
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal === null) throw error;
    return refusal;
  }
}

export function createTeacherEditorStore(withActor: WithActor): TeacherEditorStore {
  const usageFrom = (token: string, sql: string): Promise<UsageListAnswer> =>
    guarded(async () => {
      const { rows } = await withActor(token, (tx) => tx.query<Row>(sql));
      const entries: TemplateUsage[] = [];
      for (const row of rows) {
        const entry = usageOf(row, row.id);
        if (entry === null) return { status: "unavailable" as const };
        entries.push(entry);
      }
      return { status: "ok" as const, entries };
    });
  return {
    usage: (token) => usageFrom(token, USAGE),
    bankUsage: (token) => usageFrom(token, BANK_USAGE),
    recordUse: (token, templateId) =>
      guarded(async () => {
        const { rows } = await withActor(token, (tx) => tx.query<Row>(USE, [templateId]));
        const entry = rows.length === 1 ? usageOf(rows[0], templateId) : null;
        return entry === null
          ? { status: "unavailable" as const }
          : { status: "ok" as const, entry };
      }),
    plans: (token, documentId) =>
      guarded(async () => {
        const { rows } = await withWork(withActor, token, documentId, (tx, { id }) =>
          tx.query<Row>(PLANS, [id]),
        );
        const plans = plansOf(rows);
        return plans === null
          ? { status: "unavailable" as const }
          : { status: "ok" as const, plans };
      }),
    createPlan: (token, documentId, revision, input, requestKey) =>
      guarded(async () => {
        if (!Number.isSafeInteger(revision) || revision < 1) {
          return { status: "invalid_input" as const };
        }
        const payload = JSON.stringify(
          input.map((item) => ({
            text: item.text,
            nodeId: item.nodeId ?? null,
            threadId: item.threadId,
          })),
        );
        const { rows } = await withWork(withActor, token, documentId, (tx, { id }) =>
          requestKey === undefined
            ? tx.query<Row>(CREATE, [id, revision, payload])
            : tx.query<Row>(CREATE_WITH_KEY, [id, requestKey, revision, payload]),
        );
        const planId = rows[0]?.planId;
        const createdAt = minuteOf(rows[0]?.planAt);
        if (
          rows.length !== input.length ||
          typeof planId !== "string" ||
          !UUID.test(planId) ||
          createdAt === null
        ) {
          return { status: "unavailable" as const };
        }
        const items: RevisionPlanItem[] = [];
        for (const [index, row] of rows.entries()) {
          const given = input[index]!;
          if (
            row.planId !== planId ||
            typeof row.itemId !== "string" ||
            !UUID.test(row.itemId) ||
            row.position !== index + 1
          ) {
            return { status: "unavailable" as const };
          }
          items.push({
            id: row.itemId,
            position: index + 1,
            text: given.text,
            nodeId: given.nodeId ?? null,
            ...(given.threadId ? { threadId: given.threadId } : {}),
            steps: [],
          });
        }
        return { status: "ok" as const, plan: { id: planId, revision, createdAt, items } };
      }),
    addStep: (token, documentId, planId, itemId, input, requestKey) =>
      guarded(async () => {
        const text = input.text ?? null;
        const { rows } = await withWork(withActor, token, documentId, (tx, { id }) =>
          requestKey === undefined
            ? tx.query<Row>(STEP, [id, planId, itemId, input.kind, input.state, text])
            : tx.query<Row>(STEP_WITH_KEY, [
                id,
                requestKey,
                planId,
                itemId,
                input.kind,
                input.state,
                text,
              ]),
        );
        const row = rows.length === 1 ? rows[0] : undefined;
        const createdAt = minuteOf(row?.stepAt);
        if (typeof row?.seq !== "number" || !Number.isInteger(row.seq) || createdAt === null) {
          return { status: "unavailable" as const };
        }
        return {
          status: "ok" as const,
          step: { seq: row.seq, kind: input.kind, state: input.state, text, createdAt },
        };
      }),
  };
}
