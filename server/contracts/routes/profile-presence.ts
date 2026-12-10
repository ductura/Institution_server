import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-STANJE (srv-stanje): the presence of the signed-in person, one of online,
// busy or away (docs/contracts/profile-presence-v1.md). The interface draws the
// small corner of the person only when the server sends a state; the words
// shown there ("Na mreži", "Zauzet/Zauzeta", "Odsutan/Odsutna") belong to the
// front, the server sends only the code. Two new routes, nothing existing
// changes (profile.me.get keeps its shape).

/** The three states, in the order of the interface. */
export const PRESENCE_STATUSES = ["online", "busy", "away"] as const;

const Status = Type.Union(PRESENCE_STATUSES.map((s) => Type.Literal(s)));

/** The state, or null while the person never set one (no corner is drawn). */
export const ProfilePresence = closed({ status: Type.Union([Status, Type.Null()]) });

const OWN =
  "Only the signed-in person's own state: nobody else reads or sets it, whatever the role.";

export const profilePresenceGet = defineRoute({
  id: "profile.presence.get",
  method: "GET",
  path: "/api/v1/profile/presence",
  inventory: "app/api/profile/presence/route.ts",
  access: "signed_in",
  summary: `The presence of the signed-in person (SRV-STANJE): {status}, one of online, busy or away, or null while none was set. ${OWN}`,
  request: {},
  responses: [{ status: 200, description: "the state, or null", body: ProfilePresence }],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

export const profilePresencePut = defineRoute({
  id: "profile.presence.put",
  method: "PUT",
  path: "/api/v1/profile/presence",
  inventory: "app/api/profile/presence/route.ts",
  access: "signed_in",
  summary: `Sets the presence of the signed-in person: exactly {status}, one of online, busy or away; null removes it (no corner is drawn again). Any other word or shape is 422 invalid_input. Answers the state as kept. ${OWN}`,
  request: { contentType: "application/json", maxBodyBytes: 256, body: ProfilePresence },
  responses: [{ status: 200, description: "the state as kept", body: ProfilePresence }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const profilePresenceRoutes = [profilePresenceGet, profilePresencePut] as const;
