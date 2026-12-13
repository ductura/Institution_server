import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-PUSH (Graditelj, Ductus#2071 c.7627669847): Web Push of three kinds of notification (a
// revision, a deadline, a mentor's comment) and the push settings of each account. Off behind a
// switch (PUSH_ENABLED in server/domain/push) until the owner turns it on with the VAPID keys in
// the environment. The push carries only the category and the id of the notification, never a
// text, a name or a work; the browser shows its own sentence and opens the inbox. Mobile push is a
// later step. Every route is the caller's own: the account comes from the session only (C-23).

const END = "(?![\\s\\S])";
/** base64url (RFC 4648 §5); some browsers pad, so up to two "=" are taken and dropped. */
const BASE64URL = "^[A-Za-z0-9_-]+={0,2}$";
const OFF = error(503, "push_disabled");
const PATH = "/api/v1/push";
const INVENTORY = "app/api/push/route.ts";
const SUBSCRIPTION_PATH = `${PATH}/subscription`;
const SUBSCRIPTION_INVENTORY = "app/api/push/subscription/route.ts";
const PREFERENCES_PATH = `${PATH}/preferences`;
const PREFERENCES_INVENTORY = "app/api/push/preferences/route.ts";
const Endpoint = Type.String({ minLength: 9, maxLength: 2048, pattern: "^https://" });

const Preferences = closed({
  revision: Type.Boolean(),
  deadline: Type.Boolean(),
  mentorComment: Type.Boolean(),
});

export const pushStatusGet = defineRoute({
  id: "push.status.get",
  method: "GET",
  path: PATH,
  inventory: INVENTORY,
  access: "signed_in",
  summary:
    "Whether this server sends Web Push. enabled is true only while the server's switch is on and its VAPID keys are configured; applicationServerKey is then the public VAPID key (base64url, an uncompressed P-256 point) the browser subscribes with, else null. While false the web offers no push and push.subscription.put is 503 push_disabled. Writes nothing.",
  request: {},
  responses: [
    {
      status: 200,
      description: "whether push is on, and the key to subscribe with",
      body: closed({
        enabled: Type.Boolean(),
        applicationServerKey: Type.Union([
          Type.String({ pattern: `^B[A-Za-z0-9_-]{86}${END}` }),
          Type.Null(),
        ]),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

export const pushSubscriptionPut = defineRoute({
  id: "push.subscription.put",
  method: "PUT",
  path: SUBSCRIPTION_PATH,
  inventory: SUBSCRIPTION_INVENTORY,
  access: "signed_in",
  summary:
    "Adds or renews the caller's push subscription of this browser: the browser's PushSubscription.toJSON() as application/json, {endpoint, keys: {p256dh, auth}, expirationTime}. The endpoint must be an https URL of a known push service (Google, Mozilla, Apple, Microsoft), without a user or a port; anything else, or keys that are not a P-256 point and a 16-byte secret, is 422 invalid_input. The browser owns its endpoint: one subscribed by another account of the same browser passes to the caller, with nothing of the other's queue. An account keeps at most 10 subscriptions, the newest. While push is off 503 push_disabled.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: closed({
      endpoint: Endpoint,
      keys: closed({
        p256dh: Type.String({ minLength: 87, maxLength: 89, pattern: BASE64URL }),
        auth: Type.String({ minLength: 22, maxLength: 24, pattern: BASE64URL }),
      }),
      expirationTime: Type.Optional(Type.Union([Type.Number(), Type.Null()])),
    }),
  },
  responses: [{ status: 204, description: "subscribed" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    OFF,
    error(503, "unavailable"),
  ],
});

export const pushSubscriptionDelete = defineRoute({
  id: "push.subscription.delete",
  method: "DELETE",
  path: SUBSCRIPTION_PATH,
  inventory: SUBSCRIPTION_INVENTORY,
  access: "signed_in",
  summary:
    "Drops the caller's push subscription of an endpoint: {endpoint} as application/json, the endpoint the browser unsubscribed. 204 also when the caller had none of that endpoint (another's or an unknown one), so nothing tells whose it is. Works while push is off, so a browser can always withdraw.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 4096,
    body: closed({ endpoint: Endpoint }),
  },
  responses: [
    { status: 204, description: "no subscription of the caller is left on that endpoint" },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const pushPreferencesGet = defineRoute({
  id: "push.preferences.get",
  method: "GET",
  path: PREFERENCES_PATH,
  inventory: PREFERENCES_INVENTORY,
  access: "signed_in",
  summary:
    "The caller's push switches, one per category: revision (a work returned for revision, a revision sent for review), deadline (a deadline within 24 hours) and mentorComment (a teacher's published comment). An account that never set them has all three on. A kind muted in the application (notifications.muted-kinds-all) is not pushed either. Readable while push is off.",
  request: {},
  responses: [{ status: 200, description: "the three switches", body: Preferences }],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

export const pushPreferencesPut = defineRoute({
  id: "push.preferences.put",
  method: "PUT",
  path: PREFERENCES_PATH,
  inventory: PREFERENCES_INVENTORY,
  access: "signed_in",
  summary:
    "Replaces the caller's push switches: {revision, deadline, mentorComment} as application/json, all three. A switch turned off drops what it had queued and not yet sent. Answers the switches as saved. Writable while push is off.",
  request: { contentType: "application/json", maxBodyBytes: 256, body: Preferences },
  responses: [{ status: 200, description: "the switches as saved", body: Preferences }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const pushRoutes = [
  pushStatusGet,
  pushSubscriptionPut,
  pushSubscriptionDelete,
  pushPreferencesGet,
  pushPreferencesPut,
] as const;
