import { Type } from "@sinclair/typebox";

/**
 * ARH-S9b: the shared request key on a route that declares no 409. The key with other content is
 * the route's own 422, so an existing client meets no status it does not know
 * (server/database/README.md, "Ključ zahtjeva").
 */
export const RequestKeyWithoutConflict = Type.Optional(
  Type.String({
    pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
    description:
      "ARH-S9b: one key per press of the button, repeated when the same request is sent again. The same key with the same content writes nothing more and answers with what was stored the first time; with other content it is 422 invalid_input. Kept for 24 hours, for the caller and this action only. Without the field every request is a new one.",
  }),
);

/** ARH-S9b: the same key on a route that already declares 409: with other content it is conflict. */
export const RequestKeyWithConflict = Type.Optional(
  Type.String({
    pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
    description:
      "ARH-S9b: one key per press of the button, repeated when the same request is sent again. The same key with the same content writes nothing more and answers with what was stored the first time; with other content it is 409 conflict. Kept for 24 hours, for the caller and this action only. Without the field every request is a new one.",
  }),
);
