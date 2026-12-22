// ARH-S7c (plan ARHITEKTURA-ULOGA, ductura/.github#232): Aplication_server
// redeems the one-time code of an operator's sign-in, server to server; the
// browser never does (the edge proxy forwards only /api/v1/* here).
//
//   POST /internal/v1/operator-prijava/iskoristi   {code, state}
//     200 {subjekt, uloga: "operator", fido2PotvrdenoU, istjece}
//     401 a missing or wrong token, and nothing else
//     410 a code that is unknown, spent, expired, of another state, of an
//         operator no longer allowed or of a confirmation older than 15 min
//     400 {greska: "neispravan_unos"}, 503
//
// Authorization: Bearer DUCTURA_OPERATOR_EXCHANGE_TOKEN, a secret of its own
// (at least 32 characters, never equal to DUCTURA_PROVISIONING_TOKEN) from the
// environment, never from the repository; compared as in
// internal-institutions.ts. Without a valid token the route answers 404, as an
// unknown path. Like the provisioning routes it is not in ROUTES.
import { createHash } from "node:crypto";

import { Type } from "@sinclair/typebox";

import {
  APS_SIGN_IN_STATE_PATTERN,
  FALLBACK,
  type ErrorSpec,
  type RouteContract,
} from "../contracts/index.ts";
import { operatorApsCodes, type OperatorApsCodes } from "../database/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { bearerMatches, provisioningToken } from "./internal-institutions.ts";
import { readBodyWithLimit } from "./mutation-request.ts";
import { sendInternalRefusal, sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { parseJson } from "./request-json.ts";
import { type Route, sendJson } from "./router.ts";

export const OPERATOR_EXCHANGE_TOKEN_VARIABLE = "DUCTURA_OPERATOR_EXCHANGE_TOKEN";
export const OPERATOR_EXCHANGE_TOKEN_MIN_LENGTH = 32;
export const OPERATOR_EXCHANGE_MAX_BODY_BYTES = 1024;
export const OPERATOR_EXCHANGE_BODY_TIMEOUT_MS = 5_000;
/** 32 random bytes in base64url, as the sign-in route issues them. */
const CODE_RE = /^[A-Za-z0-9_-]{43}$/u;
const STATE_RE = new RegExp(APS_SIGN_IN_STATE_PATTERN, "u");

const bare = (status: number, code: string): ErrorSpec => ({ status, code, key: "", body: "none" });

export const INTERNAL_OPERATOR_SIGN_IN_POST: RouteContract = {
  id: "internal.operator-sign-in.post",
  method: "POST",
  path: "/internal/v1/operator-prijava/iskoristi",
  inventory: "ductura/.github#232",
  access: "anyone",
  summary: "Aplication_server redeems an operator's one-time sign-in code (bearer token).",
  request: { contentType: "application/json", maxBodyBytes: OPERATOR_EXCHANGE_MAX_BODY_BYTES },
  responses: [
    {
      status: 200,
      description: "the operator",
      body: Type.Object(
        {
          subjekt: Type.String({ format: "uuid" }),
          uloga: Type.Literal("operator"),
          fido2PotvrdenoU: Type.String({ format: "date-time" }),
          istjece: Type.String({ format: "date-time" }),
        },
        { additionalProperties: false },
      ),
    },
  ],
  errors: [
    {
      status: 400,
      code: "neispravan_unos",
      key: "",
      body: Type.Object(
        { greska: Type.Literal("neispravan_unos") },
        { additionalProperties: false },
      ),
    },
    bare(401, "unauthorized"),
    bare(410, "gone"),
    bare(503, "unavailable"),
  ],
};

/**
 * The token of the environment, or null while the exchange is off: unset,
 * shorter than 32 characters, not printable ASCII without spaces, or equal to the provisioning token.
 */
export function operatorExchangeToken(
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  const value = env[OPERATOR_EXCHANGE_TOKEN_VARIABLE];
  if (value === undefined || value.length < OPERATOR_EXCHANGE_TOKEN_MIN_LENGTH) return null;
  // Aplication_server accepts only printable ASCII without spaces; the same rule here.
  if (!/^[!-~]+$/u.test(value)) return null;
  return value === provisioningToken(env) ? null : value;
}

const sha256 = (text: string): Buffer => createHash("sha256").update(text, "utf8").digest();

/** The own data value of `key`, or undefined for a getter or a missing key. */
function own(object: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}

/** `{code, state}` and nothing else, both in their exact shape, else null. */
export function checkExchangeBody(parsed: unknown): { code: string; state: string } | null {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const keys = Reflect.ownKeys(parsed);
  if (keys.length !== 2 || !keys.includes("code") || !keys.includes("state")) return null;
  const code = own(parsed, "code");
  const state = own(parsed, "state");
  return typeof code === "string" &&
    CODE_RE.test(code) &&
    typeof state === "string" &&
    STATE_RE.test(state)
    ? { code, state }
    : null;
}

function isJson(values: readonly string[] | undefined): boolean {
  return (
    values?.length === 1 && values[0]?.split(";")[0]?.trim().toLowerCase() === "application/json"
  );
}

export type InternalOperatorSignInOptions = {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** For tests: a port of their own. Default: the ductus_auth pool. */
  readonly codes?: Pick<OperatorApsCodes, "redeem">;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

export function createInternalOperatorSignInRoute(options: InternalOperatorSignInOptions): Route {
  const token = operatorExchangeToken(options.env);
  const expected = token === null ? null : sha256(token);
  const codes = options.codes ?? operatorApsCodes;
  const timeoutMs = options.timeoutMs ?? OPERATOR_EXCHANGE_BODY_TIMEOUT_MS;
  const contract = INTERNAL_OPERATOR_SIGN_IN_POST;
  return {
    contract,
    async handle(request, response) {
      if (expected === null) {
        return sendProblem(response, FALLBACK.error.status, FALLBACK.error.code);
      }
      if (!bearerMatches(request, expected)) return sendInternalRefusal(response, contract, 401);
      const invalid = () =>
        sendInternalRefusal(response, contract, 400, { greska: "neispravan_unos" });
      if (!isJson(request.headersDistinct["content-type"])) {
        response.setHeader("Connection", "close");
        return invalid();
      }
      const body = await readBodyWithLimit(request, OPERATOR_EXCHANGE_MAX_BODY_BYTES, timeoutMs);
      if (!body.ok) {
        response.setHeader("Connection", "close");
        return invalid();
      }
      const parsed = parseJson(body.bytes);
      if (!parsed.ok) return invalid();
      const checked = checkExchangeBody(parsed.value);
      if (checked === null) return invalid();
      try {
        const found = await codes.redeem(sha256(checked.code), sha256(checked.state));
        if (found === null) return sendInternalRefusal(response, contract, 410);
        response.setHeader("Cache-Control", "no-store");
        return sendJson(response, 200, {
          subjekt: found.subject,
          uloga: "operator",
          fido2PotvrdenoU: found.confirmedAt.toISOString(),
          istjece: found.expiresAt.toISOString(),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        return sendInternalRefusal(response, contract, 503);
      }
    },
  };
}
