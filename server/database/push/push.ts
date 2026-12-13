// SRV-PUSH (migration 20261223660000): the ports of Web Push.
//
// PushStore is the web's: the caller's subscriptions and push switches, through
// institution.subscribe_push, unsubscribe_push, push_preferences and
// set_push_preferences. The account and institution come from the session only
// (C-23), never a parameter. Refusals are outcomes, never thrown: ZD401
// unauthorized, ZD422 invalid_input; anything else is thrown.
//
// PushQueue is the worker's, over the worker login (ductus_worker): the due
// deadline reminders of subscribed accounts, the claim of the next due
// deliveries and the record of what the push service answered. A claimed row
// carries the subscription's endpoint and public keys and the notification's
// id and category, nothing else: no text, no name, no work.
import type pg from "pg";

import type { PushCategory, PushOutcome } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";

export type PushPreferences = {
  readonly revision: boolean;
  readonly deadline: boolean;
  readonly mentorComment: boolean;
};
export type PushSubscriptionKeys = {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
};
export type PushRefusal = "unauthorized" | "invalid_input";
export type PushChange = { readonly status: "ok" } | { readonly status: PushRefusal };
export type PushPreferencesAnswer =
  | { readonly status: "ok"; readonly preferences: PushPreferences }
  | { readonly status: PushRefusal };

export type PushStore = {
  subscribe(token: string, subscription: PushSubscriptionKeys): Promise<PushChange>;
  /** Drops the caller's own subscription of the endpoint; none is also ok. */
  unsubscribe(token: string, endpoint: string): Promise<PushChange>;
  preferences(token: string): Promise<PushPreferencesAnswer>;
  setPreferences(token: string, preferences: PushPreferences): Promise<PushPreferencesAnswer>;
};

export type PushDelivery = {
  readonly deliveryId: string;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly category: PushCategory;
  readonly notificationId: string;
  readonly attempts: number;
};

/** The one statement a call runs; the worker's pool (autocommit, one transaction per call). */
export type PushQueuePool = Pick<pg.Pool, "query">;

export type PushQueue = {
  /** Makes the due deadline reminders of subscribed accounts; how many. */
  deadlineReminders(): Promise<number>;
  /** Expires, purges and claims at most `limit` (1 to 100) due deliveries. */
  claim(limit: number): Promise<PushDelivery[]>;
  /** Records the push service's answer; false for a delivery already finished or unknown. */
  record(deliveryId: string, outcome: PushOutcome): Promise<boolean>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const CATEGORIES: ReadonlySet<string> = new Set(["revision", "deadline", "mentor_comment"]);
const OUTCOMES: ReadonlySet<string> = new Set(["sent", "failed", "retry", "gone"]);

function refusalOf(error: unknown): PushRefusal | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ZD401") return "unauthorized";
  if (code === "ZD422") return "invalid_input";
  return undefined;
}

async function refusing<T extends { status: "ok" }>(
  run: () => Promise<T>,
): Promise<T | { status: PushRefusal }> {
  try {
    return await run();
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal !== undefined) return { status: refusal };
    throw error;
  }
}

type PreferenceRow = { revision: unknown; deadline: unknown; mentorComment: unknown };

function preferencesOf(rows: readonly PreferenceRow[]): PushPreferences {
  const row = rows[0];
  if (
    rows.length !== 1 ||
    typeof row?.revision !== "boolean" ||
    typeof row.deadline !== "boolean" ||
    typeof row.mentorComment !== "boolean"
  )
    throw new Error("unexpected push preferences");
  return { revision: row.revision, deadline: row.deadline, mentorComment: row.mentorComment };
}

export function createPushStore(withActor: WithActor): PushStore {
  return {
    subscribe: (token, { endpoint, p256dh, auth }) =>
      refusing(() =>
        withActor(token, async (tx) => {
          await tx.query("SELECT institution.subscribe_push($1, $2, $3)", [endpoint, p256dh, auth]);
          return { status: "ok" as const };
        }),
      ),
    unsubscribe: (token, endpoint) =>
      refusing(() =>
        withActor(token, async (tx) => {
          await tx.query("SELECT institution.unsubscribe_push($1)", [endpoint]);
          return { status: "ok" as const };
        }),
      ),
    preferences: (token) =>
      refusing(() =>
        withActor(token, async (tx) => {
          const result = await tx.query<PreferenceRow>(
            'SELECT revision, deadline, mentor_comment AS "mentorComment" FROM institution.push_preferences()',
          );
          return { status: "ok" as const, preferences: preferencesOf(result.rows) };
        }),
      ),
    setPreferences: (token, { revision, deadline, mentorComment }) =>
      refusing(() =>
        withActor(token, async (tx) => {
          const result = await tx.query<PreferenceRow>(
            `SELECT revision, deadline, mentor_comment AS "mentorComment"
               FROM institution.set_push_preferences($1::boolean, $2::boolean, $3::boolean)`,
            [revision, deadline, mentorComment],
          );
          const saved = preferencesOf(result.rows);
          if (
            saved.revision !== revision ||
            saved.deadline !== deadline ||
            saved.mentorComment !== mentorComment
          )
            throw new Error("unconfirmed push preferences");
          return { status: "ok" as const, preferences: saved };
        }),
      ),
  };
}

type DeliveryRow = {
  deliveryId: unknown;
  endpoint: unknown;
  p256dh: unknown;
  auth: unknown;
  category: unknown;
  notificationId: unknown;
  attempts: unknown;
};

function deliveryOf(row: DeliveryRow): PushDelivery {
  const { deliveryId: id, endpoint, p256dh, auth, category, notificationId: notification } = row;
  if (
    typeof id !== "string" ||
    !UUID.test(id) ||
    typeof endpoint !== "string" ||
    typeof p256dh !== "string" ||
    typeof auth !== "string" ||
    typeof category !== "string" ||
    !CATEGORIES.has(category) ||
    typeof notification !== "string" ||
    !UUID.test(notification) ||
    typeof row.attempts !== "number" ||
    !Number.isSafeInteger(row.attempts)
  )
    throw new Error("unexpected push delivery");
  return {
    deliveryId: id,
    endpoint,
    p256dh,
    auth,
    category: category as PushCategory,
    notificationId: notification,
    attempts: row.attempts,
  };
}

export function createPushQueue(pool: PushQueuePool): PushQueue {
  return {
    async deadlineReminders() {
      const result = await pool.query<{ made: unknown }>(
        "SELECT app.worker_push_deadline_reminders() AS made",
      );
      const made = result.rows[0]?.made;
      if (result.rows.length !== 1 || typeof made !== "number" || !Number.isSafeInteger(made))
        throw new Error("unexpected deadline reminder count");
      return made;
    },
    async claim(limit) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
        throw new RangeError("push claim limit");
      const result = await pool.query<DeliveryRow>(
        `SELECT delivery_id AS "deliveryId", endpoint, p256dh, auth, category,
                notification_id AS "notificationId", attempts
           FROM app.worker_claim_push_deliveries($1::integer)`,
        [limit],
      );
      return result.rows.map(deliveryOf);
    },
    async record(deliveryId, outcome) {
      if (!UUID.test(deliveryId) || !OUTCOMES.has(outcome)) throw new RangeError("push record");
      const result = await pool.query<{ recorded: unknown }>(
        "SELECT app.worker_record_push_delivery($1::uuid, $2) AS recorded",
        [deliveryId, outcome],
      );
      const recorded = result.rows[0]?.recorded;
      if (result.rows.length !== 1 || typeof recorded !== "boolean")
        throw new Error("unexpected push record");
      return recorded;
    },
  };
}
