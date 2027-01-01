/**
 * R-143: what the client says interrupted the recording before a commit marked
 * `stepsNotReceived` (docs/contracts/steps-not-received-v1.md). A statement of
 * the browser, not a proof, and nothing of the device; none is unknown.
 */
export const INTERRUPTION_CAUSES = ["offline", "unclean_close"] as const;
export type InterruptionCause = (typeof INTERRUPTION_CAUSES)[number];

export type ClientInterruption = { cause: InterruptionCause; statedBy: "client" };

export function isInterruptionCause(value: unknown): value is InterruptionCause {
  return (INTERRUPTION_CAUSES as readonly unknown[]).includes(value);
}

/** Exactly {cause, statedBy: "client"}, with a known cause. */
export function isClientInterruption(value: unknown): value is ClientInterruption {
  if (value === null || typeof value !== "object" || Object.keys(value).length !== 2) return false;
  const { cause, statedBy } = value as Record<string, unknown>;
  return isInterruptionCause(cause) && statedBy === "client";
}
