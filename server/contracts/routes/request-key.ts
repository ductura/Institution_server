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

/** ARH-S9b: the key on a route whose repeat does not answer with what the first request stored. */
export const requestKeyAnswering = (refusal: string, answer: string) =>
  Type.Optional(
    Type.String({
      pattern: KEY,
      description: `ARH-S9b: one key per press of the button, repeated when the same request is sent again. ${answer} With other content it is ${refusal}. ${KEPT}`,
    }),
  );
