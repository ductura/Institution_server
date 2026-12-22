// PUT /api/v1/settings/values (S-1J-g, DAN-826-1b; contract Ductus#1836
// c.6934961046). The handler over the settings write service of server/roles
// (826-1a): media type (415) and session cookie (401) before the body is read,
// the body under the contract's limit (413, 408, 400), strict JSON (400),
// then the service, which refuses what the contract or catalogue does not
// take (422) before the port. Origin is pipeline step 7. The port's adapter
// and the mounting follow in 826-2. A write of the institution or system
// level runs through the operator trail (SIG-OPERATER-TRAG): one admin.action
// record with the outcome, and no write when that record cannot be made. The
// record names the account kind the level is for (institution_admin,
// app_admin): the database lets only that kind write it, so a refused write
// of another account is a failed record with that account's id. The
// network_security level had two writers (institution administrator and, since
// APP-ADMIN-PRIJAVA, application administrator); since ARH-S5 (O2) the database
// lets only the application administrator write it, so an institution
// administrator's attempt is refused and recordWhen keeps no record of it. The
// record still names the kind
// the caller holds: app_admin when app.my_app_admin() says so before the
// write, institution_admin otherwise (the database then lets only that kind
// write it, and recordWhen keeps the record only for a write it proved).
// A teacher.* key of a caller without the confirmed teacher role is refused
// by the service as any other refusal of the catalogue: 422, nothing written
// (POST-SRV-NASTAVNIK-ZADANO; the contract had no 403 for it then). An
// operator.* key of a caller who is no network engineer is 403 forbidden,
// which the contract of this route has, and nothing is written
// (POST-SRV-OPERATER-OSOBNO).
import { ROUTES } from "../contracts/index.ts";
import {
  type AppAdminReader,
  createAppAdminReader,
  createMyAccountReader,
  type MyAccountReader,
  type SettingsWriteOutcome,
  createTeacherAccessReader,
  type SettingsWriter,
  type TeacherAccessReader,
  type WithActor,
} from "../database/index.ts";
import { createSettingsService, OPERATOR_ROLE_REQUIRED } from "../roles/index.ts";
import { sessionTokenFromCookie } from "../session/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { readBodyWithLimit } from "./mutation-request.ts";
import type { OperatorTrail } from "./operator-trail.ts";
import { sendProblem } from "./problem.ts";
import { parseJson } from "./request-json.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";
import { refuse } from "./security-headers.ts";

const PUT_ID = "settings.values.put";
const found = ROUTES.find((route) => route.id === PUT_ID);
if (found === undefined) throw new Error(`no contract ${PUT_ID}`);
const contract = found;

export const SETTINGS_PUT_MAX_BYTES = contract.request.maxBodyBytes ?? 1024;
export const SETTINGS_PUT_TIMEOUT_MS = 5_000;

export type SettingsValuesPutOptions = {
  readonly writer: SettingsWriter;
  /** The trail of the institution, network_security and system levels (SIG-OPERATER-TRAG). */
  readonly trail: OperatorTrail;
  /** Whether the caller is an application administrator (app.my_app_admin()). */
  readonly appAdmin: AppAdminReader;
  /** Whether the caller holds the confirmed teacher role, for teacher.* keys. */
  readonly teacherAccess: TeacherAccessReader;
  /** The caller's own account and its roles, for operator.* keys. */
  readonly readAccount: MyAccountReader;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

/** The contract error of each refusal of the port. */
const REFUSALS: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["unauthenticated", [401, "unauthorized"]],
  ["not_found", [404, "not_found"]],
  ["bound_crossed", [409, "bound_crossed"]],
  ["invalid", [422, "invalid_input"]],
]);

type AdminKind = "institution_admin" | "app_admin";

/**
 * The trail of a level the trail covers: who the record names and the action.
 * `"by_account"`: the level has more than one writer, and the record names the
 * kind the caller's account holds (kindOf below).
 */
const TRAILED_LEVELS: ReadonlyMap<
  unknown,
  { readonly accountKind: AdminKind | "by_account"; readonly action: string }
> = new Map([
  ["institution", { accountKind: "institution_admin", action: "change_institution_settings" }],
  // OP-PRAVA-POSTAVKE: the institution administrator writes this level;
  // APP-ADMIN-PRIJAVA: and the application administrator.
  ["network_security", { accountKind: "by_account", action: "change_network_security_settings" }],
  ["system", { accountKind: "app_admin", action: "change_system_settings" }],
]);

/**
 * The kind of a level with two writers: app_admin for an application
 * administrator, institution_admin for any other account (the database lets
 * only an institution administrator write then, and recordWhen keeps the
 * record only for a write it proved). No session is undefined: 401.
 */
async function kindOf(appAdmin: AppAdminReader, token: string): Promise<AdminKind | undefined> {
  const answer = await appAdmin(token);
  if (answer.ok) return "app_admin";
  return answer.reason === "forbidden" ? "institution_admin" : undefined;
}

/** Outcomes the database gives only after its role check of the level passed. */
const PROVEN: ReadonlySet<string> = new Set(["saved", "bound_crossed"]);

/** The level of a plain JSON object body, own data only; anything else is undefined. */
function levelOf(body: unknown): unknown {
  if (typeof body !== "object" || body === null || Object.getPrototypeOf(body) !== Object.prototype)
    return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(body, "level");
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}

/** Content-Type exactly once, media type application/json. */
function isJson(values: readonly string[] | undefined): boolean {
  return (
    values?.length === 1 && values[0]?.split(";")[0]?.trim().toLowerCase() === "application/json"
  );
}

export function createSettingsValuesPutRoute(options: SettingsValuesPutOptions): Route {
  const service = createSettingsService(options.writer, options.teacherAccess, options.readAccount);
  const timeoutMs = options.timeoutMs ?? SETTINGS_PUT_TIMEOUT_MS;
  return {
    contract,
    async handle(request, response) {
      // Refusals before the whole body was read close the connection (refuse).
      if (!isJson(request.headersDistinct["content-type"])) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const token = sessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const body = await readBodyWithLimit(request, SETTINGS_PUT_MAX_BYTES, timeoutMs);
      if (!body.ok) return refuse(response, body.status, body.reason);
      const parsed = parseJson(body.bytes);
      if (!parsed.ok) return sendProblem(response, 400, "invalid_json");
      let outcome: SettingsWriteOutcome;
      try {
        const level = TRAILED_LEVELS.get(levelOf(parsed.value));
        const put = () => service.put(token, parsed.value);
        let result: Awaited<ReturnType<typeof put>>;
        if (level === undefined) {
          result = await put();
        } else {
          const accountKind =
            level.accountKind === "by_account"
              ? await kindOf(options.appAdmin, token)
              : level.accountKind;
          if (accountKind === undefined) return sendProblem(response, 401, "unauthorized");
          const traced = await options.trail(
            token,
            response,
            {
              accountKind,
              action: level.action,
              recordWhen: (done: Awaited<ReturnType<typeof put>>) =>
                done.ok && PROVEN.has(done.value.status),
            },
            put,
            (done) => done.ok && done.value.status === "saved",
          );
          if ("refused" in traced) {
            return traced.refused === 401
              ? sendProblem(response, 401, "unauthorized")
              : sendProblem(response, 503, "unavailable");
          }
          result = traced.ran;
        }
        if (!result.ok)
          return result.error.code === OPERATOR_ROLE_REQUIRED
            ? sendProblem(response, 403, "forbidden")
            : sendProblem(response, 422, "invalid_input");
        outcome = result.value;
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        return sendProblem(response, 503, "unavailable");
      }
      if (outcome.status === "saved") {
        const { key, value, bound, changed } = outcome;
        return sendJson(response, 200, { key, value, bound, changed });
      }
      const [status, code] = REFUSALS.get(outcome.status) ?? [503, "unavailable"];
      sendProblem(response, status, code);
    },
  };
}

/**
 * The route server/server.ts mounts: main's settings writer and its
 * application withActor for the caller's application administrator check.
 */
export function createSettingsValuesPutRouteFor(
  main: { readonly settingsWriter: SettingsWriter; readonly withActor: WithActor },
  trail: OperatorTrail,
): Route {
  return createSettingsValuesPutRoute({
    writer: main.settingsWriter,
    trail,
    appAdmin: createAppAdminReader(main.withActor),
    teacherAccess: createTeacherAccessReader(main.withActor),
    readAccount: createMyAccountReader(main.withActor),
  });
}
