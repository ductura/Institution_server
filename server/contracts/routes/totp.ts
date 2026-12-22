import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// IDE-2FA-SRV: TOTP (RFC 6238, SHA-1, 6 digits, 30 s) as the second factor of
// teachers and administrators. Never a way to sign in (D-09): every route
// needs an AAI@EduHr session. A confirmation lasts as long as the session.
// Five wrong codes in a row lock the factor for 15 minutes (429).

const BODY_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
] as const;

/** Six digits from the authenticator app. */
const TotpCode = Type.String({ pattern: "^[0-9]{6}(?![\\s\\S])" });
/** XXXX-XXXX-XXXX-XXXX in base32; shown once, stored only as a hash. */
const RecoveryCode = Type.String({
  pattern: "^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}(?![\\s\\S])",
});
/** As typed: dashes may be left out, letters in either case. */
const RecoveryCodeInput = Type.String({
  pattern: "^[A-Za-z2-7]{4}-?[A-Za-z2-7]{4}-?[A-Za-z2-7]{4}-?[A-Za-z2-7]{4}(?![\\s\\S])",
});
const RecoveryCodes = closed({
  recoveryCodes: Type.Array(RecoveryCode, { minItems: 10, maxItems: 10 }),
});
const CODE_BODY = {
  contentType: "application/json" as const,
  maxBodyBytes: 256,
  body: closed({ code: TotpCode }),
};
const EMPTY_BODY = {
  contentType: "application/json" as const,
  maxBodyBytes: 64,
  body: Type.Object({}, { maxProperties: 0 }),
};
/** A wrong code; a replayed one is the same answer. */
const CODE_ERRORS = [
  error(403, "forbidden"),
  error(422, "code_refused"),
  error(429, "too_many_attempts"),
] as const;

export const secondFactorGet = defineRoute({
  id: "auth.second-factor.get",
  method: "GET",
  path: "/api/v1/auth/second-factor",
  inventory: "app/api/auth/second-factor/route.ts",
  access: "signed_in",
  summary:
    "The second factor of the caller's own session: whether the account must hold one (a confirmed administrator or an operator), the TOTP state (active, pending, none), whether a security key is registered, whether this session confirmed a factor, how many recovery codes are left and whether TOTP is locked. Never a secret or a code. 401 without a live session.",
  // IDE-2FA-SRV-NASTAVNIK: a description, not the summary (a changed summary breaks v1).
  description:
    "required is also true for a teacher of an institution that asks its teachers for two-step sign-in, while the teacher's role is in force. Which of the two requirements applies is not published.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the state of the caller's second factor",
      body: closed({
        required: Type.Boolean(),
        totp: Type.Union([Type.Literal("active"), Type.Literal("pending"), Type.Literal("none")]),
        webauthn: Type.Boolean(),
        confirmed: Type.Boolean(),
        recoveryCodesLeft: Type.Integer({ minimum: 0, maximum: 10 }),
        locked: Type.Boolean(),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

export const totpEnrolmentPost = defineRoute({
  id: "auth.totp-enrolment.post",
  method: "POST",
  path: "/api/v1/auth/totp/enrolment",
  inventory: "app/api/auth/totp/enrolment/route.ts",
  access: "signed_in",
  summary:
    "Starts TOTP for a confirmed teacher or administrator: a new secret of 20 random bytes, sealed before it is stored and answered once as base32 and as an otpauth URI whose label is the service only. A pending start is replaced. Once the account holds a factor, a new start needs a factor confirmed in this session (403). 503 while the server has no TOTP key.",
  request: EMPTY_BODY,
  responses: [
    {
      status: 200,
      description: "secret for the authenticator app; confirm it with a code",
      body: closed({
        secret: Type.String({ pattern: "^[A-Z2-7]{32}(?![\\s\\S])" }),
        otpauthUri: Type.String({ maxLength: 256, pattern: "^otpauth://totp/Ductura\\?" }),
      }),
    },
  ],
  errors: [...BODY_ERRORS, error(403, "forbidden")],
});

export const totpEnrolmentConfirmPost = defineRoute({
  id: "auth.totp-enrolment-confirm.post",
  method: "POST",
  path: "/api/v1/auth/totp/enrolment/confirm",
  inventory: "app/api/auth/totp/enrolment/confirm/route.ts",
  access: "signed_in",
  summary:
    "Confirms the pending TOTP with a code of the app. It becomes the account's active TOTP (replacing an earlier one), confirms this session and answers ten recovery codes, once. 403 without a pending start; 422 code_refused for a wrong code (counted) or one already used (not counted); 429 for the attempt that locks and while locked. 503 while the server has no TOTP key.",
  request: CODE_BODY,
  responses: [
    { status: 200, description: "enrolled; recovery codes shown once", body: RecoveryCodes },
  ],
  errors: [...BODY_ERRORS, ...CODE_ERRORS],
});

export const totpVerifyPost = defineRoute({
  id: "auth.totp-verify.post",
  method: "POST",
  path: "/api/v1/auth/totp/verify",
  inventory: "app/api/auth/totp/verify/route.ts",
  access: "signed_in",
  summary:
    "Confirms this session with a code of the active TOTP; a code is accepted once. 403 without an active TOTP; 422 code_refused for a wrong code (counted) or one already used (not counted); 429 for the attempt that locks and while locked. 503 while the server has no TOTP key.",
  request: CODE_BODY,
  responses: [{ status: 204, description: "session confirmed" }],
  errors: [...BODY_ERRORS, ...CODE_ERRORS],
});

export const totpRecoveryPost = defineRoute({
  id: "auth.totp-recovery.post",
  method: "POST",
  path: "/api/v1/auth/totp/recovery",
  inventory: "app/api/auth/totp/recovery/route.ts",
  access: "signed_in",
  summary:
    "Confirms this session with one unused recovery code of the active TOTP and spends it. 403 without an active TOTP; 422 code_refused for a wrong or spent code (counted with TOTP codes); 429 for the attempt that locks and while locked.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 256,
    body: closed({ code: RecoveryCodeInput }),
  },
  responses: [{ status: 204, description: "session confirmed; the code is spent" }],
  errors: [...BODY_ERRORS, ...CODE_ERRORS],
});

export const totpRecoveryCodesPost = defineRoute({
  id: "auth.totp-recovery-codes.post",
  method: "POST",
  path: "/api/v1/auth/totp/recovery-codes",
  inventory: "app/api/auth/totp/recovery-codes/route.ts",
  access: "signed_in",
  summary:
    "Ten new recovery codes replace every earlier one, used or not, and are answered once. 403 without an active TOTP or without a factor confirmed in this session.",
  request: EMPTY_BODY,
  responses: [{ status: 200, description: "new recovery codes shown once", body: RecoveryCodes }],
  errors: [...BODY_ERRORS, error(403, "forbidden")],
});

export const totpRoutes = [
  secondFactorGet,
  totpEnrolmentPost,
  totpEnrolmentConfirmPost,
  totpVerifyPost,
  totpRecoveryPost,
  totpRecoveryCodesPost,
] as const;
