// The TOTP routes of IDE-2FA-SRV (contracts server/contracts/routes/totp.ts):
// the second-factor status, enrolment start and confirmation, verification,
// a recovery code and new recovery codes. Never a way to sign in (D-09): every
// route needs a live AAI@EduHr session. As webauthn.ts: token before media
// type, the body under the contract's limit, strict JSON and the closed
// schema, then the port, which is also the check that the session is alive.
// Secrets and codes go only into the answer (no-store), never into a log.
// A wrong code is counted only after the secret was read and opened; while
// the factor is locked the read refuses first, so nothing is counted then.
import { randomBytes as nodeRandomBytes, randomUUID } from "node:crypto";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../contracts/index.ts";
import type {
  TotpAuth,
  SecondFactorStatusReader,
  TotpUnavailableReason,
} from "../database/index.ts";
import type { LogWriter } from "../log/index.ts";
import {
  base32Encode,
  liveSessionTokenFromCookie,
  matchTotp,
  newRecoveryCodes,
  newTotpSecret,
  openTotpSecret,
  otpauthUri,
  recordActivity,
  recoveryCodeHash,
  sealTotpSecret,
} from "../session/index.ts";

import type { Databases } from "./databases.ts";
import { reportServerError } from "./error-catalog.ts";
import { readBodyWithLimit } from "./mutation-request.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { parseJson } from "./request-json.ts";
import { type Route, sendJson } from "./router.ts";
import { refuse } from "./security-headers.ts";

type Contract = (typeof ROUTES)[number];
function contractOf(id: string): Contract {
  const contract = ROUTES.find((route) => route.id === id);
  if (contract === undefined) throw new Error(`no contract ${id}`);
  return contract;
}
function bodyOf(id: string) {
  const contract = contractOf(id);
  const schema = contract.request.body;
  const maxBytes = contract.request.maxBodyBytes;
  if (schema === undefined || maxBytes === undefined) throw new Error(`no contract body for ${id}`);
  return { contract, schema, maxBytes };
}
const STATUS = contractOf("auth.second-factor.get");
const ENROLMENT = bodyOf("auth.totp-enrolment.post");
const CONFIRM = bodyOf("auth.totp-enrolment-confirm.post");
const VERIFY = bodyOf("auth.totp-verify.post");
const RECOVERY = bodyOf("auth.totp-recovery.post");
const RECOVERY_CODES = bodyOf("auth.totp-recovery-codes.post");
type BodyRoute = typeof ENROLMENT;

export const TOTP_BODY_TIMEOUT_MS = 5_000;

/** Closed reasons of the one stderr line before a 503; never a secret, code or message. */
export type TotpFault =
  "key_missing" | "secret_unreadable" | "unexpected_result" | TotpUnavailableReason | "invalid";

export type TotpRouteOptions = {
  readonly totp: TotpAuth;
  readonly status: SecondFactorStatusReader;
  /** DUCTURA_TOTP_KEY, parsed once at startup; null answers 503 where it is needed. */
  readonly key: Buffer | null;
  /** Session activity after a confirmation (session/recordActivity over the app withActor). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** The log service; without it the routes answer but record nothing. */
  readonly log?: LogWriter;
  readonly now?: () => Date;
  /** For tests: fixed secret and recovery-code bytes. */
  readonly randomBytes?: (size: number) => Uint8Array;
  /** For tests: a fixed credential id. */
  readonly randomUUID?: () => string;
  readonly bodyTimeoutMs?: number;
};

type Response = Parameters<Route["handle"]>[1];
type Refused = {
  readonly status: "unauthenticated" | "forbidden" | "locked" | "invalid" | "replayed";
};
type Unavailable = { readonly status: "unavailable"; readonly reason: TotpUnavailableReason };

function isJson(values: readonly string[] | undefined): boolean {
  return (
    values?.length === 1 && values[0]?.split(";")[0]?.trim().toLowerCase() === "application/json"
  );
}

function recordFault(record: {
  event: "totp_fault";
  route: string;
  reason: TotpFault;
  requestId: string;
}) {
  try {
    console.error(JSON.stringify(record));
  } catch {
    // A broken stderr must not turn the 503 into a crash.
  }
}

/** The entry point reads DUCTURA_TOTP_KEY through these (it does not import session). */
export { parseTotpKey, totpKeyProblems } from "../session/index.ts";

/** The six routes over the TOTP port; tests pass a fake port and a fake log. */
export function createTotpRoutes(options: TotpRouteOptions): Route[] {
  const { totp, key } = options;
  const now = options.now ?? (() => new Date());
  const random = options.randomBytes ?? nodeRandomBytes;
  const uuid = options.randomUUID ?? randomUUID;
  const bodyTimeoutMs = options.bodyTimeoutMs ?? TOTP_BODY_TIMEOUT_MS;

  const fault = (response: Response, id: string, reason: TotpFault) => {
    recordFault({ event: "totp_fault", route: id, reason, requestId: requestIdOf(response) });
    sendProblem(response, 503, "unavailable");
  };
  const thrown = (response: Response, id: string, error: unknown) => {
    reportServerError("route", error, requestIdOf(response), id);
    sendProblem(response, 503, "unavailable");
  };
  /** Never awaited: the answer does not wait for the log. */
  const emit = (response: Response, event: string, fields: Record<string, unknown> = {}) => {
    const log = options.log;
    if (log === undefined) return;
    const record = {
      time: now().toISOString(),
      event,
      requestId: requestIdOf(response),
      accountKind: "anonymous",
      fields,
    };
    void Promise.resolve()
      .then(() => log(record))
      .catch(() => undefined);
  };
  const touch = async (token: string) => {
    try {
      await options.recordActivity(token);
    } catch {
      // Activity is best effort, thrown or rejected.
    }
  };
  /** A refusal of the port as the contract's error, or a fault. */
  const refused = (response: Response, id: string, result: Refused | Unavailable): void => {
    switch (result.status) {
      case "unauthenticated":
        return sendProblem(response, 401, "unauthorized");
      case "forbidden":
        return sendProblem(response, 403, "forbidden");
      case "locked":
        return sendProblem(response, 429, "too_many_attempts");
      case "replayed":
        // A used code: the same answer as a wrong one, not counted.
        return sendProblem(response, 422, "code_refused");
      case "invalid":
        // Every value the port gets here was made by this code.
        return fault(response, id, "invalid");
      case "unavailable":
        return fault(response, id, result.reason);
    }
  };

  async function intro(
    request: Parameters<Route["handle"]>[0],
    response: Response,
    route: BodyRoute,
  ): Promise<{ token: string; body: Record<string, string> } | null> {
    const token = liveSessionTokenFromCookie(request.headers.cookie);
    if (token === undefined) return (refuse(response, 401, "unauthorized"), null);
    if (!isJson(request.headersDistinct["content-type"])) {
      return (refuse(response, 415, "unsupported_media_type"), null);
    }
    const body = await readBodyWithLimit(request, route.maxBytes, bodyTimeoutMs);
    if (!body.ok) return (refuse(response, body.status, body.reason), null);
    const parsed = parseJson(body.bytes);
    if (!parsed.ok) return (sendProblem(response, 400, "invalid_json"), null);
    if (!Value.Check(route.schema, parsed.value)) {
      return (sendProblem(response, 422, "invalid_input"), null);
    }
    return { token, body: parsed.value as Record<string, string> };
  }

  /** Ten new codes and their hashes; a code that has no hash is a bug here. */
  const freshCodes = () => {
    const codes = newRecoveryCodes(random);
    const hashes = codes.map((code) => {
      const hash = recoveryCodeHash(code);
      if (hash === null) throw new Error("recovery code without a hash");
      return hash;
    });
    return { codes, hashes };
  };

  const statusRoute: Route = {
    contract: STATUS,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      try {
        const result = await options.status(token);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status !== "read") return fault(response, STATUS.id, "status_malformed");
        // Only the published fields: which requirement applies stays the server's.
        const { required, totp, webauthn, confirmed, recoveryCodesLeft, locked } = result.value;
        return sendJson(response, 200, {
          required,
          totp,
          webauthn,
          confirmed,
          recoveryCodesLeft,
          locked,
        });
      } catch (error) {
        return thrown(response, STATUS.id, error);
      }
    },
  };

  const enrolmentRoute: Route = {
    contract: ENROLMENT.contract,
    async handle(request, response) {
      const read = await intro(request, response, ENROLMENT);
      if (read === null) return;
      if (key === null) return fault(response, ENROLMENT.contract.id, "key_missing");
      const secret = newTotpSecret(random);
      const credentialId = uuid();
      try {
        const result = await totp.begin(
          read.token,
          credentialId,
          sealTotpSecret(key, credentialId, secret),
        );
        if (result.status !== "begun") return refused(response, ENROLMENT.contract.id, result);
      } catch (error) {
        return thrown(response, ENROLMENT.contract.id, error);
      }
      const text = base32Encode(secret);
      sendJson(response, 200, { secret: text, otpauthUri: otpauthUri(text) });
      emit(response, "authn.totp_enrolment_started");
      await touch(read.token);
    },
  };

  /** Confirmation of the pending credential (enrolment) or of the active one (verify). */
  const codeRoute = (route: BodyRoute, pending: boolean): Route => ({
    contract: route.contract,
    async handle(request, response) {
      const read = await intro(request, response, route);
      if (read === null) return;
      const id = route.contract.id;
      if (key === null) return fault(response, id, "key_missing");
      const { token } = read;
      try {
        const found = await totp.secret(token, pending);
        if (found.status !== "read") return refused(response, id, found);
        const { credentialId } = found.row;
        const secret = openTotpSecret(key, credentialId, found.row.sealed);
        if (secret === null) return fault(response, id, "secret_unreadable");
        const code = read.body.code ?? "";
        const at = now().getTime();
        const step = matchTotp(secret, code, at, found.row.lastStep);
        if (
          step === null &&
          found.row.lastStep !== null &&
          matchTotp(secret, code, at, null) !== null
        ) {
          // A code of a step already accepted: refused like a wrong one, not counted.
          return sendProblem(response, 422, "code_refused");
        }
        if (step === null) {
          const counted = await totp.fail(token, credentialId);
          if (counted.status !== "counted") return refused(response, id, counted);
          emit(response, "authn.totp_failed", { reason: "wrong_code", locked: counted.locked });
          return counted.locked
            ? sendProblem(response, 429, "too_many_attempts")
            : sendProblem(response, 422, "code_refused");
        }
        const fresh = pending ? freshCodes() : null;
        const result = await totp.confirm(token, credentialId, step, fresh?.hashes ?? null);
        if (result.status !== "enrolled" && result.status !== "verified") {
          return refused(response, id, result);
        }
        if ((result.status === "enrolled") !== pending)
          return fault(response, id, "unexpected_result");
        if (fresh === null) {
          response.writeHead(204, { "cache-control": "no-store" });
          response.end();
          emit(response, "authn.totp_verified");
        } else {
          sendJson(response, 200, { recoveryCodes: fresh.codes });
          emit(response, "authn.totp_enrolment_confirmed");
        }
      } catch (error) {
        return thrown(response, id, error);
      }
      await touch(token);
    },
  });

  const recoveryRoute: Route = {
    contract: RECOVERY.contract,
    async handle(request, response) {
      const read = await intro(request, response, RECOVERY);
      if (read === null) return;
      const id = RECOVERY.contract.id;
      const hash = recoveryCodeHash(read.body.code ?? "");
      if (hash === null) return sendProblem(response, 422, "code_refused");
      try {
        const result = await totp.recover(read.token, hash);
        switch (result.status) {
          case "confirmed":
            response.writeHead(204, { "cache-control": "no-store" });
            response.end();
            emit(response, "authn.totp_recovery_code_used");
            break;
          case "refused":
          case "locked": {
            const locked = result.status === "locked";
            emit(response, "authn.totp_failed", { reason: "wrong_recovery_code", locked });
            return locked
              ? sendProblem(response, 429, "too_many_attempts")
              : sendProblem(response, 422, "code_refused");
          }
          default:
            return refused(response, id, result);
        }
      } catch (error) {
        return thrown(response, id, error);
      }
      await touch(read.token);
    },
  };

  const recoveryCodesRoute: Route = {
    contract: RECOVERY_CODES.contract,
    async handle(request, response) {
      const read = await intro(request, response, RECOVERY_CODES);
      if (read === null) return;
      const id = RECOVERY_CODES.contract.id;
      try {
        const fresh = freshCodes();
        const result = await totp.replaceCodes(read.token, fresh.hashes);
        if (result.status !== "replaced") return refused(response, id, result);
        sendJson(response, 200, { recoveryCodes: fresh.codes });
        emit(response, "authn.totp_recovery_codes_regenerated");
      } catch (error) {
        return thrown(response, id, error);
      }
      await touch(read.token);
    },
  };

  return [
    statusRoute,
    enrolmentRoute,
    codeRoute(CONFIRM, true),
    codeRoute(VERIFY, false),
    recoveryRoute,
    recoveryCodesRoute,
  ];
}

/** The TOTP routes as server/server.ts mounts them: the port over auth, status and activity over app. */
export function createTotpRoutesFor(
  main: Pick<Databases["main"], "withActor" | "totp">,
  options: { readonly key: Buffer | null; readonly log?: LogWriter },
): Route[] {
  return createTotpRoutes({
    totp: main.totp,
    status: main.totp.status,
    key: options.key,
    ...(options.log === undefined ? {} : { log: options.log }),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
