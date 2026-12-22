import { Type } from "@sinclair/typebox";

import { error } from "../schema/index.ts";

/**
 * Refusals of the Ductus mutation guard and body reader at 078c780
 * (src/server/http/mutation-request.ts: checkMutationRequest,
 * readBodyWithLimit), in the default problem body. Routes new in DAN-803 have
 * no v1 body to keep, so several errors of one status are a plain oneOf.
 */
export const MUTATION_GUARD = [
  error(403, "origin_missing"),
  error(403, "origin_mismatch"),
  error(403, "cross_site"),
  error(413, "body_too_large"),
  error(408, "body_timeout"),
  error(400, "content_length_invalid"),
  error(400, "content_length_mismatch"),
  error(400, "body_stream_error"),
] as const;

const SUBMISSION_ID = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
/** The submission the teacher was shown; null when they were shown none (ARH-C1). */
export const ShownSubmissionId = Type.Union([Type.String({ pattern: SUBMISSION_ID }), Type.Null()]);
/** The same as an optional field: an act on a work holds only for the submission it was made for. */
export const ExpectedShownSubmissionId = Type.Optional(
  Type.Union(ShownSubmissionId.anyOf, {
    description:
      "ARH-C1: the live submission the teacher was shown, null when they were shown none. When the work has another one, or none, or for null any, the answer is 409 conflict and nothing is written. Without the field nothing is compared.",
  }),
);

/**
 * SRV-V13-UGOVOR-VRSTA: the kind of document of an assignment or work, "text" or "slides"
 * (docs/contracts/slides-v1.md). Optional only because a new required field is a breaking
 * change (contracts:breaking); a client without it treats the work as text.
 */
export const DocumentKind = Type.Union([Type.Literal("text"), Type.Literal("slides")]);

/**
 * SRV-V14-KIND-ENUM: the kind of work with the value DocumentKind cannot take. Widening
 * DocumentKind to "spreadsheet" is refused by contracts:breaking, so it stays text|slides and
 * every route that carries documentKind carries this optional workKind beside it. The rule
 * for a client: kind = workKind ?? documentKind ?? "text". The server always sends workKind;
 * documentKind only for "text" and "slides". A request naming both with different values
 * is the existing 422.
 */
export const WorkKind = Type.Union([
  Type.Literal("text"),
  Type.Literal("slides"),
  Type.Literal("spreadsheet"),
]);

/**
 * The confirmation code of a bound submission receipt (20261220530000): 16
 * characters of Crockford base32 without I, L, O and U, in 4 groups of 4,
 * upper case, as the database's CHECK and the receipt print it.
 */
export const ConfirmationCode = Type.String({
  pattern: "^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$",
});

/**
 * AI-RAZINE-KOLEGIJ-SRV (docs/contracts/ai-levels-v1.md §7): the key of one of the
 * institution's AI levels, optional on the three course-creation routes.
 */
export const AiLevelKey = Type.String({
  pattern: "^[a-z][a-z0-9_-]{0,39}(?![\\s\\S])",
  description:
    "AI-RAZINE-KOLEGIJ-SRV (optional): one of the institution's AI levels usable now (an active level, or a template key while the institution has stored none), whose policy aiPolicy must be; otherwise 422 invalid_input. Absent, the course reads as the template level of its aiPolicy. Where the same course sent again answers its id, another level is 409 conflict, as another policy; teacher.course-openings.post offers an existing course whatever the level.",
});
