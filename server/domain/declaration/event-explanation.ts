import { hasOnlyKeys, isPlainObject } from "../json/index.ts";

import { isPasteSignEventId, pasteSignBlockOf, saysSomething } from "./paste-sign-note.ts";
import { isCanonicalUuid, keySet } from "./shape.ts";
import { isFormText } from "./text.ts";

// NF-STUDENT-OBJASNJENJE (student-objasnjava-proces; Daniel 8. 12. 2026.): beside
// the explanation of a declaration mismatch (question.ts), the student who owns
// a work adds context to any event of its timeline or any checkpoint (a paste,
// an import, a large jump of text). One of a closed list of contexts and,
// optionally, a text of their own. An explanation is evidence and only ever
// added: a later one replaces an earlier one by naming it (`supersedes`), and
// the earlier one stays. No verdict: nothing here says whether it is true, and
// it changes no event, summary or receipt. The database checks every rule
// again (migration 20261221960000).

/** The contexts a student can give, closed: the client words them. */
export const EVENT_EXPLANATION_CONTEXTS = [
  "own_notes",
  "dictated",
  "own_earlier_text",
  "moved_within_work",
  "other",
] as const;
export type EventExplanationContext = (typeof EVENT_EXPLANATION_CONTEXTS)[number];

/** The student's own text: up to 1000 code points, multiline. */
export const MAX_EVENT_EXPLANATION_CODE_POINTS = 1000;

/** The event id as the timeline names it (as the event disputes). */
const EVENT_ID = /^[a-z][a-z0-9_.:/-]{0,127}$/u;

export type EventExplanationInput = {
  readonly eventId: string;
  readonly context: EventExplanationContext;
  readonly text: string | null;
  readonly supersedes: string | null;
};

const REQUIRED = ["eventId", "context"] as const;
const KEYS = keySet("eventId", "context", "text", "supersedes");

/** A plain object with no key outside `keys`, every one an own enumerable data property. */
function isClosedObject(
  value: unknown,
  keys: ReadonlySet<string>,
): value is Record<string, unknown> {
  return (
    isPlainObject(value) &&
    hasOnlyKeys(value, keys) &&
    Object.values(Object.getOwnPropertyDescriptors(value)).every(
      (d) => "value" in d && d.enumerable,
    )
  );
}

export function isEventExplanationContext(value: unknown): value is EventExplanationContext {
  return (EVENT_EXPLANATION_CONTEXTS as readonly unknown[]).includes(value);
}

export function isEventExplanationEventId(value: unknown): value is string {
  return typeof value === "string" && EVENT_ID.test(value);
}

/** A text of the explanation: NFC, trimmed, no control but line feed, no bidi, 1 to 1000 code points. */
export function isEventExplanationText(value: unknown): value is string {
  return isFormText(value, MAX_EVENT_EXPLANATION_CODE_POINTS);
}

/**
 * The body of `work.event-explanations.post`: a closed object with eventId and
 * context, and optionally text and supersedes (absent or null: none). `other`
 * needs a text. A note beside a sign (paste-sign-note.ts) names a block and says
 * something, whatever its context. Whether supersedes names the newest explanation of the event
 * is the database's check (409).
 */
export function parseEventExplanationBody(
  value: unknown,
): { ok: true; input: EventExplanationInput } | { ok: false } {
  if (!isClosedObject(value, KEYS)) return { ok: false };
  if (!REQUIRED.every((key) => Object.hasOwn(value, key))) return { ok: false };
  const { eventId, context } = value;
  const text = value["text"] ?? null;
  const supersedes = value["supersedes"] ?? null;
  if (!isEventExplanationEventId(eventId) || !isEventExplanationContext(context)) {
    return { ok: false };
  }
  if (text !== null && !isEventExplanationText(text)) return { ok: false };
  if (context === "other" && text === null) return { ok: false };
  if (isPasteSignEventId(eventId) && (pasteSignBlockOf(eventId) === null || !saysSomething(text))) {
    return { ok: false };
  }
  if (supersedes !== null && !isCanonicalUuid(supersedes)) return { ok: false };
  return { ok: true, input: { eventId, context, text, supersedes } };
}
