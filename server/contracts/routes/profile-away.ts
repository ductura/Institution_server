import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";

// POST-SRV-ODSUTNOST (Daniel 12 Dec 2026, settings and sounds): the signed-in person's away period
// with a short note of their own (migration 20261225330000). Whoever writes to them in that period
// sees the note in the conversation at most once a day (messages.conversation-messages.get,
// awayNotices); never the person themselves, and in a group once a day, not once per writer. The
// other members of a conversation read that the person is away (messages.conversations.get,
// awayMemberIds). The server sends a state, never words: "Odsutan" and "Odsutna" belong to the
// front. Two new routes, nothing existing changes.

/** The note: plain text (never markup to render), line breaks allowed. */
export const AWAY_NOTE_MAX = 500;
/** The longest period, and how far ahead it may end. */
export const AWAY_MAX_DAYS = 366;

/** ISO 8601 UTC (Date.toISOString). */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });

// A text without NUL and without a lone surrogate (PostgreSQL refuses both); every other refused
// character (control or invisible, only white space) is the database's 422.
const NOTE_TEXT = `^(?:${CODE_POINT}|[^\\u0000\\uD800-\\uDFFF])+${END}`;

/** The period and the note, as the person set them. */
export const AwayPeriod = closed({
  startsAt: Instant,
  /** After startsAt; the period holds from startsAt up to, not including, endsAt. */
  endsAt: Instant,
  note: Type.String({ minLength: 1, maxLength: AWAY_NOTE_MAX }),
});

/** The caller's period while it has not ended, or null; active while it holds now. */
export const ProfileAway = closed({
  away: Type.Union([AwayPeriod, Type.Null()]),
  /** The period holds now: the front shows the person as away. False with no period. */
  active: Type.Boolean(),
});

export const ProfileAwayInput = closed({
  away: Type.Union([
    closed({
      startsAt: Instant,
      endsAt: Instant,
      note: Type.String({ minLength: 1, maxLength: AWAY_NOTE_MAX, pattern: NOTE_TEXT }),
    }),
    Type.Null(),
  ]),
});

const OWN =
  "Only the signed-in person's own period: nobody else reads or sets it, whatever the role.";

export const profileAwayGet = defineRoute({
  id: "profile.away.get",
  method: "GET",
  path: "/api/v1/profile/away",
  inventory: "app/api/profile/away/route.ts",
  access: "signed_in",
  summary: `The away period of the signed-in person (POST-SRV-ODSUTNOST): {away, active}, away being {startsAt, endsAt, note} while the period has not ended (null when there is none or it ended), active true while it holds now. The front shows the person as away from active; the server sends no words. ${OWN}`,
  request: {},
  responses: [{ status: 200, description: "the period, or null", body: ProfileAway }],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

export const profileAwayPut = defineRoute({
  id: "profile.away.put",
  method: "PUT",
  path: "/api/v1/profile/away",
  inventory: "app/api/profile/away/route.ts",
  access: "signed_in",
  summary: `Sets the away period of the signed-in person: {away: {startsAt, endsAt, note}}, or {away: null} to clear it. endsAt after startsAt and in the future, the period at most ${AWAY_MAX_DAYS} days long and ending at most ${AWAY_MAX_DAYS} days from now; note is the person's own plain text, 1 to ${AWAY_NOTE_MAX} characters, line breaks allowed, no control or invisible characters and not only white space. While it holds, whoever writes in a conversation with the person sees the note there at most once a day per conversation (never the person themselves), and the other members read the person as away. Anything else is 422 invalid_input. Answers the period as kept, like profile.away.get. ${OWN}`,
  request: { contentType: "application/json", maxBodyBytes: 4096, body: ProfileAwayInput },
  responses: [{ status: 200, description: "the period as kept", body: ProfileAway }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const profileAwayRoutes = [profileAwayGet, profileAwayPut] as const;
