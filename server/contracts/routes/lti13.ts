import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { RequestKeyOfScoreSending } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";

// LTI13-SRV (Ductus#2077; Daniel 18 Dec 2026 "Može da"): Ductura as an LTI 1.3
// Advantage tool for Merlin and Moodle. The platform starts a login (third
// party initiated, lti.initiation.get or lti.initiation.post), its authorization endpoint
// posts the signed id token back (lti.launch.post), and the tool publishes its
// public keys (lti.jwks.get). A launch NEVER opens a session (D-09: a person
// signs in only through AAI@EduHr) and never grants access (C-23): the browser
// is sent to the page /aplikacija/lti, and once the person is signed in the
// launch is claimed (lti.launch-claim.post). A teacher of an assignment then
// links the resource link to it (lti.resource-link.post), answers a Deep
// Linking request with it (lti.deep-link.post), sends a score of a student
// after confirming it (lti.scores.post; Ductura keeps no grade, PG-10) and
// reads the platform's membership list (lti.members.get). No AI share and no
// detector. The platform registrations and the tool's key are configuration
// and secrets of the server (§6); without them every route answers 503.
// Database: 20261226260000_lti13_tool.sql.

/** Where a verified launch sends the browser; the page claims the launch after login. */
export const LTI_LAUNCH_PAGE = "/aplikacija/lti";
/** The largest form a platform posts (an id token is at most 16 KiB). */
export const LTI_FORM_MAX_BYTES = 32 * 1024;
/** The largest JSON body of a teacher's request. */
export const LTI_MAX_BODY_BYTES = 4 * 1024;
/** The highest score and maximum a teacher may send. */
export const LTI_SCORE_MAX = 1000;
/** The longest comment with a score, in code points. */
export const LTI_COMMENT_MAX = 1000;
/** The most members of a platform's list (as server/external/lti13). */
export const LTI_MEMBERS_MAX = 5000;

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const PathId = Type.String({ minLength: 1, maxLength: 64 });
const LtiRole = Type.Union([
  Type.Literal("teacher"),
  Type.Literal("student"),
  Type.Literal("other"),
]);
const MessageType = Type.Union([Type.Literal("resource_link"), Type.Literal("deep_linking")]);

// A browser navigation: success is a 303, failure a page.
const redirect = {
  status: 303,
  description: "redirect",
  headers: ["location", "set-cookie"],
} as const;
const PAGE_REFUSALS = [
  error(400, "bad_request", "html"),
  error(413, "body_too_large", "html"),
  error(503, "unavailable", "html"),
];
const JSON_REFUSALS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
  error(404, "not_found"),
  error(409, "conflict"),
  error(503, "unavailable"),
];

/** The parameters of a third-party initiated login (LTI Core 1.3 §4.1, Security Framework §5.1.1.1). */
const Initiation = Type.Object({
  iss: Type.Optional(Type.String({ maxLength: 2048 })),
  login_hint: Type.Optional(Type.String({ maxLength: 2048 })),
  target_link_uri: Type.Optional(Type.String({ maxLength: 2048 })),
  lti_message_hint: Type.Optional(Type.String({ maxLength: 2048 })),
  client_id: Type.Optional(Type.String({ maxLength: 255 })),
  lti_deployment_id: Type.Optional(Type.String({ maxLength: 255 })),
});
const INITIATION_SUMMARY =
  "LTI 1.3 third-party initiated login from a platform registered in the server's configuration: iss, login_hint and target_link_uri required, client_id and lti_deployment_id checked when sent, target_link_uri only on the tool's origin. Keeps a single-use attempt (five minutes), sets the binding cookie and answers 303 to the platform's authorization endpoint. Never opens a session. An unknown platform or deployment, a missing parameter or a foreign target is 400; no configuration is 503.";

export const ltiInitiationGet = defineRoute({
  id: "lti.initiation.get",
  method: "GET",
  path: "/api/v1/lti/initiation",
  inventory: "app/api/lti/initiation/route.ts",
  access: "anyone",
  summary: INITIATION_SUMMARY,
  // Open on purpose: a platform may send its own parameters, which are ignored.
  request: { query: Initiation },
  responses: [redirect],
  errors: PAGE_REFUSALS,
});

export const ltiInitiationPost = defineRoute({
  id: "lti.initiation.post",
  method: "POST",
  path: "/api/v1/lti/initiation",
  inventory: "app/api/lti/initiation/route.ts",
  access: "anyone",
  summary: `${INITIATION_SUMMARY} The same as a form post from the platform's page (cross-site, no session cookie read).`,
  request: {
    contentType: "application/x-www-form-urlencoded",
    maxBodyBytes: LTI_FORM_MAX_BYTES,
    body: Initiation,
  },
  responses: [redirect],
  errors: PAGE_REFUSALS,
});

export const ltiLaunchPost = defineRoute({
  id: "lti.launch.post",
  method: "POST",
  path: "/api/v1/lti/launch",
  inventory: "app/api/lti/launch/route.ts",
  access: "anyone",
  summary:
    "The platform's authorization endpoint posts the signed id token (form_post: id_token, state). The state is taken once and must match the binding cookie; the token is checked (RS256 from the platform's keys, iss, aud and azp, time, nonce, version 1.3.0, deployment, message type, target). A Deep Linking request must accept ltiResourceLink. What the token said is kept for ten minutes behind a single-use handle cookie, and the answer is 303 to /aplikacija/lti. Never opens a session and never signs anybody in (D-09). Any refusal is 400 with no detail; no configuration is 503.",
  request: {
    contentType: "application/x-www-form-urlencoded",
    maxBodyBytes: LTI_FORM_MAX_BYTES,
    // Open on purpose: a platform may post other fields, which are ignored.
    body: Type.Object({
      id_token: Type.String({ minLength: 1, maxLength: 16 * 1024 }),
      state: Type.String({ minLength: 1, maxLength: 128 }),
    }),
  },
  responses: [redirect],
  errors: PAGE_REFUSALS,
});

const Jwk = closed({
  kty: Type.Literal("RSA"),
  n: Type.String({ minLength: 1, maxLength: 1024 }),
  e: Type.String({ minLength: 1, maxLength: 16 }),
  kid: Type.String({ minLength: 1, maxLength: 255 }),
  alg: Type.Literal("RS256"),
  use: Type.Literal("sig"),
});

export const ltiJwksGet = defineRoute({
  id: "lti.jwks.get",
  method: "GET",
  path: "/api/v1/lti/jwks",
  inventory: "app/api/lti/jwks/route.ts",
  access: "anyone",
  summary:
    "The tool's public key set (RFC 7517) for the platforms: the public parts of the tool's RS256 keys only (kty, n, e, kid, alg, use). No configuration is 503.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the public keys",
      body: closed({ keys: Type.Array(Jwk, { minItems: 1, maxItems: 4 }) }),
    },
  ],
  errors: [error(503, "unavailable")],
});

export const LtiClaim = closed({
  launchId: Uuid,
  messageType: MessageType,
  ltiRole: LtiRole,
  contextTitle: Type.Union([Type.String({ minLength: 1, maxLength: 255 }), Type.Null()]),
  assignmentId: Type.Union([Uuid, Type.Null()]),
  suggestedAssignmentId: Type.Union([Uuid, Type.Null()]),
});

export const ltiLaunchClaimPost = defineRoute({
  id: "lti.launch-claim.post",
  method: "POST",
  path: "/api/v1/lti/launch/claim",
  inventory: "app/api/lti/launch/claim/route.ts",
  access: "signed_in",
  summary:
    "The account signed in through AAI@EduHr claims the launch behind the handle cookie, within ten minutes of the launch and only at its own institution, with no body, and only when the launch names the account's own AAI@EduHr identity (hrEduPersonUniqueID, in the id token claim the registration names, letter case aside). The platform's user id is linked to the account here, once. Answers {launchId, messageType, ltiRole, contextTitle, assignmentId, suggestedAssignmentId}: assignmentId the assignment the resource link is linked to, only when the caller has a relation to it; suggestedAssignmentId the assignment the target names, only when the caller teaches it. ltiRole is what the platform claims, for display only: it opens nothing (C-23). Claiming again as the same account answers the same. No cookie, an unknown, expired or another account's launch, or another institution is 404; a launch that names another AAI@EduHr identity or none, a platform user id linked to another account, or an account linked to another user id of the platform, is 409: nothing is claimed or linked.",
  request: {},
  responses: [{ status: 200, description: "the claimed launch", body: LtiClaim }],
  errors: [
    error(403, "origin_missing"),
    error(403, "origin_mismatch"),
    error(403, "cross_site"),
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const ltiResourceLinkPost = defineRoute({
  id: "lti.resource-link.post",
  method: "POST",
  path: "/api/v1/lti/launches/{launchId}/resource-link",
  inventory: "app/api/lti/launches/[launchId]/resource-link/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the assignment links the resource link of their own claimed resource link launch (one claiming the teacher role, at most an hour since the claim) to it, exactly {assignmentId}. Answers {assignmentId, scores, members}: whether the platform named a line item (AGS) and a membership list (NRPS). A link to another assignment is rewritten only by a teacher of that one too, else 409. Another's, an unknown, a student's or an old launch, and an assignment the caller does not teach, are 404; a body that is not exactly this is 422.",
  request: {
    params: closed({ launchId: PathId }),
    contentType: "application/json",
    maxBodyBytes: LTI_MAX_BODY_BYTES,
    body: closed({ assignmentId: Uuid }),
  },
  responses: [
    {
      status: 200,
      description: "the resource link is linked",
      body: closed({ assignmentId: Uuid, scores: Type.Boolean(), members: Type.Boolean() }),
    },
  ],
  errors: JSON_REFUSALS,
});

export const ltiDeepLinkPost = defineRoute({
  id: "lti.deep-link.post",
  method: "POST",
  path: "/api/v1/lti/launches/{launchId}/deep-link",
  inventory: "app/api/lti/launches/[launchId]/deep-link/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the assignment answers the Deep Linking request of their own claimed launch with it, once, exactly {assignmentId}. Answers {returnUrl, jwt}: the page posts the signed LtiDeepLinkingResponse (one ltiResourceLink on the tool's origin, with a line item of maximum 100) as the form field JWT to returnUrl. Another's, an unknown, an answered or an old launch, and an assignment the caller does not teach, are 404; a body that is not exactly this is 422.",
  request: {
    params: closed({ launchId: PathId }),
    contentType: "application/json",
    maxBodyBytes: LTI_MAX_BODY_BYTES,
    body: closed({ assignmentId: Uuid }),
  },
  responses: [
    {
      status: 200,
      description: "the signed response for the platform",
      body: closed({
        returnUrl: Type.String({ minLength: 9, maxLength: 2048, pattern: "^https://" }),
        jwt: Type.String({ minLength: 1, maxLength: 16 * 1024 }),
      }),
    },
  ],
  errors: JSON_REFUSALS,
});

export const ltiScoresPost = defineRoute({
  id: "lti.scores.post",
  method: "POST",
  path: "/api/v1/lti/assignments/{assignmentId}/scores",
  inventory: "app/api/lti/assignments/[assignmentId]/scores/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the assignment sends the score of an open student of its course to every platform whose linked resource link has a line item and knows the student, after confirming it: exactly {studentId, scoreGiven, scoreMaximum, comment?, confirmed: true}, scoreMaximum a whole number from 1 to 1000, scoreGiven a whole number from 0 to scoreMaximum, comment 1 to 1000 characters. Sent as Completed and FullyGraded. Answers {sent}: the number of platforms. Ductura keeps no score. Before anything is sent, one record per platform (who sends whose score to which platform, when) is kept, then its outcome: sent, refused, or unknown when the platform gave no answer in time. Any platform that refuses or does not answer makes the answer 503; the platforms that took the score keep it, and sending again replaces it. A student no platform knows, a student outside the course, an assignment the caller does not teach and an unknown assignment are 404; a body that is not exactly this is 422.",
  request: {
    params: closed({ assignmentId: PathId }),
    contentType: "application/json",
    maxBodyBytes: LTI_MAX_BODY_BYTES,
    body: closed({
      studentId: Uuid,
      scoreGiven: Type.Integer({ minimum: 0, maximum: LTI_SCORE_MAX }),
      scoreMaximum: Type.Integer({ minimum: 1, maximum: LTI_SCORE_MAX }),
      comment: Type.Optional(Type.String({ minLength: 1, maxLength: LTI_COMMENT_MAX })),
      requestKey: RequestKeyOfScoreSending,
      confirmed: Type.Literal(true),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the score is sent",
      body: closed({ sent: Type.Integer({ minimum: 1, maximum: 20 }) }),
    },
  ],
  errors: JSON_REFUSALS,
});

const LtiMember = closed({
  name: Type.Union([Type.String({ minLength: 1, maxLength: 255 }), Type.Null()]),
  ltiRole: LtiRole,
  status: Type.Union([Type.Literal("Active"), Type.Literal("Inactive")]),
  /** The student of the course this platform user claimed a launch as, else null. */
  studentId: Type.Union([Uuid, Type.Null()]),
});

export const ltiMembersGet = defineRoute({
  id: "lti.members.get",
  method: "GET",
  path: "/api/v1/lti/assignments/{assignmentId}/members",
  inventory: "app/api/lti/assignments/[assignmentId]/members/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the assignment reads the membership list (NRPS) of the platform context of its most recently linked resource link: {members: [{name, ltiRole, status, studentId}]}, name as the platform gives it (null when none), studentId the open student of the course who claimed a launch as that platform user, else null. No e-mail and no platform id. An assignment with no linked list, one the caller does not teach and an unknown assignment are 404; a platform that does not answer is 503.",
  request: { params: closed({ assignmentId: PathId }) },
  responses: [
    {
      status: 200,
      description: "the members of the platform context",
      body: closed({ members: Type.Array(LtiMember, { maxItems: LTI_MEMBERS_MAX }) }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const lti13Routes = [
  ltiInitiationGet,
  ltiInitiationPost,
  ltiLaunchPost,
  ltiJwksGet,
  ltiLaunchClaimPost,
  ltiResourceLinkPost,
  ltiDeepLinkPost,
  ltiScoresPost,
  ltiMembersGet,
] as const;
