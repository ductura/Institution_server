import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-ME-PINS: a person's pinned places, up to five links to places inside the
// application, the account's own (docs/contracts/me-pins-v1.md). The same rule is
// in server/profile/pins.ts and in the database (identity.is_pin_list); the
// three are held together by server/http/me-pins/rules.test.ts.

/** At most this many places. */
export const PINS_MAX_ITEMS = 5;
/** A place: at most this many characters. */
export const PIN_HREF_MAX_LENGTH = 256;
/** The name of a place: at most this many characters (code points). */
export const PIN_LABEL_MAX_LENGTH = 60;
/**
 * A relative path inside the application: '/' first, then only the characters
 * of a URL path, query and fragment, '%' only before two hex digits. '//'
 * anywhere is refused too (server/profile/pins.ts), which a JSON Schema
 * pattern without look-ahead cannot say on its own.
 */
export const PIN_HREF_PATTERN = "^/([A-Za-z0-9._~!$&'()*+,;=:@/?#-]|%[0-9A-Fa-f]{2})*$";

/**
 * One code point as Array.from counts it (as institution.ts): a surrogate
 * pair, a lone surrogate or any other unit. minLength and maxLength would count
 * UTF-16 units, so 60 letters outside the BMP would be refused as 120.
 */
const CODE_POINT =
  "(?:[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]|[\\uD800-\\uDBFF](?![\\uDC00-\\uDFFF])|[^\\uD800-\\uDBFF])";
const END = "(?![\\s\\S])";
/** 1 to 60 code points; which ones are allowed is the domain's rule on top. */
export const PIN_LABEL_PATTERN = `^(?:${CODE_POINT}){1,${PIN_LABEL_MAX_LENGTH}}${END}`;

const Pin = closed({
  href: Type.String({ minLength: 1, maxLength: PIN_HREF_MAX_LENGTH, pattern: PIN_HREF_PATTERN }),
  label: Type.String({ pattern: PIN_LABEL_PATTERN }),
});

/** The list, in its order. */
export const MePins = closed({ pins: Type.Array(Pin, { maxItems: PINS_MAX_ITEMS }) });

const OWN =
  "Only the signed-in person's own list: nobody else reads or writes it, whatever the role.";

export const mePinsGet = defineRoute({
  id: "me.pins.get",
  method: "GET",
  path: "/api/v1/me/pins",
  inventory: "app/api/me/pins/route.ts",
  access: "signed_in",
  summary: `The places the signed-in person pinned (SRV-ME-PINS), in their order: {pins: [{href, label}]}, an empty list when there are none. ${OWN}`,
  request: {},
  responses: [{ status: 200, description: "the pinned places", body: MePins }],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

export const mePinsPut = defineRoute({
  id: "me.pins.put",
  method: "PUT",
  path: "/api/v1/me/pins",
  inventory: "app/api/me/pins/route.ts",
  access: "signed_in",
  summary: `Replaces the whole list of pinned places with {pins}, in its order: at most ${PINS_MAX_ITEMS} of {href, label}. href is a relative path inside the application (starts with '/', no '//', no scheme or host, no white space or backslash, at most ${PIN_HREF_MAX_LENGTH} characters); label is 1 to ${PIN_LABEL_MAX_LENGTH} characters of plain text, not only white space, without control or bidirectional characters. More than ${PINS_MAX_ITEMS} is 422 too_many_pins, a bad href 422 invalid_pin_href, a bad label 422 invalid_pin_label, any other shape 422 invalid_input. An empty list removes them all. Answers the list as kept. ${OWN}`,
  request: { contentType: "application/json", maxBodyBytes: 4096, body: MePins },
  responses: [{ status: 200, description: "the pinned places as kept", body: MePins }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(422, "too_many_pins"),
    error(422, "invalid_pin_href"),
    error(422, "invalid_pin_label"),
    error(503, "unavailable"),
  ],
});

export const mePinsRoutes = [mePinsGet, mePinsPut] as const;
