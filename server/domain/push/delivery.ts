// SRV-PUSH: the headers of the one POST a push service gets, the reading of its
// answer and the payload. The payload carries no text, names or titles: the
// service worker shows the Croatian text from its own catalogue.
import type { PushCategory } from "./kinds.ts";

export type PushUrgency = "very-low" | "low" | "normal" | "high";
export type PushOutcome = "sent" | "gone" | "retry" | "failed";

const URGENCIES: readonly string[] = ["very-low", "low", "normal", "high"];
const TOPIC = /^[A-Za-z0-9_-]{1,32}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function pushRequestHeaders(input: {
  authorization: string;
  ttlSeconds: number;
  urgency: PushUrgency;
  topic?: string;
}): Record<string, string> {
  if (!Number.isInteger(input.ttlSeconds) || input.ttlSeconds < 0) {
    throw new RangeError("push TTL must be a non-negative integer");
  }
  if (!URGENCIES.includes(input.urgency)) throw new RangeError("push urgency is not valid");
  if (input.authorization === "" || /[\r\n]/u.test(input.authorization)) {
    throw new RangeError("push authorization is not valid");
  }
  const headers: Record<string, string> = {
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
  };
  headers["TTL"] = String(input.ttlSeconds);
  headers["Urgency"] = input.urgency;
  headers["Authorization"] = input.authorization;
  if (input.topic !== undefined) {
    if (!TOPIC.test(input.topic)) throw new RangeError("push topic is not valid");
    headers["Topic"] = input.topic;
  }
  return headers;
}

/** sent; gone = revoke the subscription; retry = try again later; failed = give up. */
export function pushOutcomeOf(status: number): PushOutcome {
  if (status === 200 || status === 201 || status === 202) return "sent";
  if (status === 404 || status === 410) return "gone";
  if (status === 429 || (status >= 500 && status <= 599)) return "retry";
  return "failed";
}

export function pushPayload(input: { category: PushCategory; notificationId: string }): Uint8Array {
  if (!UUID.test(input.notificationId))
    throw new RangeError("notificationId must be a lowercase UUID");
  return new TextEncoder().encode(
    JSON.stringify({ v: 1, category: input.category, notificationId: input.notificationId }),
  );
}
