// SRV-PUSH: the push of one claimed delivery, for the worker (server/worker/push, which may not
// reach the domain's rules itself). The payload is the category and the id of the notification
// only (no text, no name, no work), encrypted for the browser (RFC 8291, aes128gcm) and signed
// with the server's VAPID key (RFC 8292), posted once to the subscription's push service. The
// answer is an outcome: sent (2xx), gone (404, 410), retry (429, 5xx, no answer) or failed
// (anything else, or keys stored for the subscription that cannot be used).
import {
  encryptPushPayload,
  pushOutcomeOf,
  pushPayload,
  pushRequestHeaders,
  vapidAuthorization,
  type PushDelivery,
  type PushOutcome,
  type VapidKeys,
} from "../../database/index.ts";

/** How long a push service keeps an undelivered message: the queue expires it after a day too. */
export const PUSH_TTL_SECONDS = 86_400;
/** The longest one POST to a push service may take. */
export const PUSH_SEND_TIMEOUT_MS = 10_000;

/** One POST to a push service: its status, or "no_answer" for a network error or a timeout. */
export type PushSend = (
  endpoint: string,
  headers: Readonly<Record<string, string>>,
  body: Uint8Array,
) => Promise<number | "no_answer">;

/**
 * One POST over the given fetch, bounded in time, never following a redirect (the endpoint was
 * checked against the list of push services; a redirect would leave it). The body of the answer
 * is not read.
 */
export function createPushSend(fetchPort: typeof fetch): PushSend {
  return async (endpoint, headers, body) => {
    try {
      const answer = await fetchPort(endpoint, {
        method: "POST",
        headers: { ...headers },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(PUSH_SEND_TIMEOUT_MS),
      });
      await answer.body?.cancel().catch(() => undefined);
      return answer.status;
    } catch {
      return "no_answer";
    }
  };
}

export type PushDeliverDeps = {
  readonly keys: VapidKeys;
  readonly send: PushSend;
  readonly now?: () => Date;
};

/** The push of one delivery, as the worker's PushDeliver; never throws. */
export function createPushDeliver(deps: PushDeliverDeps) {
  const now = deps.now ?? (() => new Date());
  return async (delivery: PushDelivery): Promise<PushOutcome> => {
    let headers: Record<string, string>;
    let body: Uint8Array;
    try {
      body = encryptPushPayload({
        plaintext: pushPayload({
          category: delivery.category,
          notificationId: delivery.notificationId,
        }),
        p256dh: delivery.p256dh,
        auth: delivery.auth,
      });
      headers = pushRequestHeaders({
        authorization: vapidAuthorization({
          keys: deps.keys,
          endpoint: delivery.endpoint,
          now: now(),
        }),
        ttlSeconds: PUSH_TTL_SECONDS,
        urgency: delivery.category === "deadline" ? "high" : "normal",
      });
    } catch {
      return "failed";
    }
    const status = await deps.send(delivery.endpoint, headers, body);
    return status === "no_answer" ? "retry" : pushOutcomeOf(status);
  };
}
