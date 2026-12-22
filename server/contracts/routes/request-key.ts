import { Type } from "@sinclair/typebox";

const KEY = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const REPEAT =
  "ARH-S9b: one key per press of the button, repeated when the same request is sent again. The same key with the same content writes nothing more and answers with what was stored the first time; with other content it is";
const KEPT =
  "Kept for 24 hours, for the caller and this action only. Without the field every request is a new one.";

/** ARH-S9b: the shared request key on a route that already declares 409 conflict. */
export const RequestKeyWithConflict = Type.Optional(
  Type.String({ pattern: KEY, description: `${REPEAT} 409 conflict. ${KEPT}` }),
);

/**
 * ARH-S9b: the shared request key on a route that declares no 409. The key with other content is
 * the route's own 422, so an existing client meets no status it does not know
 * (server/database/README.md, "Ključ zahtjeva").
 */
export const RequestKeyWithoutConflict = Type.Optional(
  Type.String({ pattern: KEY, description: `${REPEAT} 422 invalid_input. ${KEPT}` }),
);

/**
 * ARH-S9b: the key on a route that stores a record under an id read from the key. The record itself
 * remembers the request, so the key does not expire after a day.
 */
const KEPT_WITH_RECORD =
  "Kept as long as the record it stored, for the caller and this action only. Without the field every request is a new one.";
export const RequestKeyKeptWithRecord = Type.Optional(
  Type.String({ pattern: KEY, description: `${REPEAT} 422 invalid_input. ${KEPT_WITH_RECORD}` }),
);

/** ARH-S9b: the same key on the import that spends the connection to the drive. */
export const RequestKeyOfCloudMilestoneImport = Type.Optional(
  Type.String({
    pattern: KEY,
    description: `${REPEAT} 422 invalid_input. For 24 hours, and while the work is not submitted, a repeat is answered from what was stored, without a connection to the provider. Later it needs a new connection and gives the same versions. ${KEPT_WITH_RECORD}`,
  }),
);

/** ARH-S9b: the key on a route whose repeat does not answer with what the first request stored. */
export const requestKeyAnswering = (refusal: string, answer: string) =>
  Type.Optional(
    Type.String({
      pattern: KEY,
      description: `ARH-S9b: one key per press of the button, repeated when the same request is sent again. ${answer} With other content it is ${refusal}. ${KEPT}`,
    }),
  );

/**
 * ARH-S9b: the shared request key on the second route of an action whose first route has no body.
 * The route exists for the key, so the body requires it.
 */
export const RequiredRequestKeyWithConflict = Type.String({
  pattern: KEY,
  description:
    "ARH-S9b: one key per press of the button, repeated when the same request is sent again. The same key with the same content writes nothing more and answers with what was stored the first time; with other content it is 409 conflict. Kept for 24 hours, for the caller and this action only.",
});

/**
 * ARH-S9b: the shared request key on an anonymous request. The server keeps no trace of the content
 * next to the caller's key, so it cannot tell a repeat from other content: both answer as the first
 * time and store nothing.
 */
export const RequestKeyOfAnonymousRequest = Type.Optional(
  Type.String({
    pattern: KEY,
    description: `ARH-S9b: one key per press of the button, repeated when the same request is sent again. A key already used stores nothing more and answers as the first time, also with other content, because the server does not link the content to the caller: a changed request needs a new key. ${KEPT}`,
  }),
);

/**
 * ARH-S9b: the shared request key on sending a score to other systems. What was sent cannot be taken
 * back, so a repeat never sends again, and an outcome that is not known stays a 503.
 */
export const RequestKeyOfScoreSending = Type.Optional(
  Type.String({
    pattern: KEY,
    description:
      "ARH-S9b: one key per press of the button, repeated only when no answer arrived. The same key with the same content never sends again: it is 200 with the same number when every platform took the score. Otherwise it is 503, also while the first request is still sending. With a key, 503 means that the outcome is not confirmed: some platforms may already hold the score. The client says so to the teacher before a new attempt, and a new attempt needs a new key. With other content it is 409 conflict. Kept for 24 hours, for the caller and this action only. Without the field every request is a new sending.",
  }),
);
