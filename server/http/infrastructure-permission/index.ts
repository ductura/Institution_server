// SRV-DOPUSTENJE-INFRA (Ductus#2064; Daniel 10. 12. 2026.): the permission
// "infrastructure", four routes over one store.
//   GET  /api/v1/ops/infrastructure-permissions              the operator's list
//   POST /api/v1/ops/infrastructure-permissions              the operator grants
//   POST /api/v1/ops/infrastructure-permissions/revocations  the operator revokes
//       Operator paths: step 3 (network) and step 8 (operator list, second
//       factor) let only an operator reach these handlers, and the database
//       refuses any account without an operator row in force (403).
//   GET  /api/v1/infrastructure/permission                   the holder's check
//       200 for an account with a grant in force, 403 for any other.
// The handlers add the same-origin read, the body check and the mapping; an
// answer outside the contract, or a throw, is 503 and the throw is reported.
// Every grant or revocation that changed something hands one
// operator.infrastructure_permission_changed record to the log, never
// awaited: the change is already in the database's own log
// (audit.infrastructure_permission_event), and a failed write loses only the
// copy.
import { Value } from "@sinclair/typebox/value";

import {
  INFRASTRUCTURE_PERMISSION,
  INFRASTRUCTURE_PERMISSIONS_PAGE,
  infrastructurePermissionGet,
  opsInfrastructurePermissionsGet,
  opsInfrastructurePermissionsPost,
  opsInfrastructureRevocationsPost,
} from "../../contracts/index.ts";
import {
  createDeviceLabelReader,
  createInfrastructurePermissions,
  type DeviceLabelReader,
  type InfrastructurePermissionAction,
  type InfrastructurePermissions,
  type WithActor,
} from "../../database/index.ts";
import type { ActionRecorder, LogWriter } from "../../log/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
  withDeviceLabel,
} from "../index.ts";

type RouteContract =
  | typeof opsInfrastructurePermissionsGet
  | typeof opsInfrastructurePermissionsPost
  | typeof opsInfrastructureRevocationsPost
  | typeof infrastructurePermissionGet;

export type InfrastructurePermissionOptions = {
  readonly store: InfrastructurePermissions;
  /** The log service; without it the routes answer but record nothing. */
  readonly log?: LogWriter;
  /**
   * KONZ-ZAPIS-SRV: the action record of the operator console
   * (public.action_record); without it nothing is recorded there.
   */
  readonly record?: ActionRecorder;
  /**
   * KONZ-UREDJAJ-TRAJNI-SRV: the device label stored on the session; without
   * it the record carries the label of the session token (v1).
   */
  readonly deviceLabel?: DeviceLabelReader;
  /** For tests: the clock of the record. */
  readonly now?: () => Date;
  /** For tests: how long a body may take. */
  readonly timeoutMs?: number;
};

/** The refusals of the store as the contract names them; anything else is 503. */
function refusalOf(status: string, unauthenticated: string): readonly [number, string] {
  switch (status) {
    case "unauthenticated":
      return [401, unauthenticated];
    case "forbidden":
      return [403, "forbidden"];
    case "not_found":
      return [404, "not_found"];
    case "conflict":
      return [409, "conflict"];
    case "invalid":
      return [422, "invalid_input"];
    default:
      return [503, "unavailable"];
  }
}

/** Only a same-origin read (or none, from a client that sends no header) passes. */
function crossSite(request: Parameters<Route["handle"]>[0]): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site !== undefined && (site.length !== 1 || site[0] !== "same-origin");
}

function hasQuery(target: string): boolean {
  const queryAt = target.indexOf("?");
  return queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0;
}

function answer(
  response: Parameters<Route["handle"]>[1],
  contract: RouteContract,
  body: Record<string, unknown>,
): boolean {
  if (Value.Check(contract.responses[0]!.body!, body)) {
    sendJson(response, 200, body);
    return true;
  }
  reportServerError(
    "route",
    new Error("answer outside the contract"),
    requestIdOf(response),
    contract.id,
  );
  sendProblem(response, 503, "unavailable");
  return false;
}

function listRoute({ store }: InfrastructurePermissionOptions): Route {
  const contract = opsInfrastructurePermissionsGet;
  return {
    contract,
    async handle(request, response) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthenticated");
      if (hasQuery(request.url ?? "")) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await store.list(token, INFRASTRUCTURE_PERMISSIONS_PAGE);
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status, "unauthenticated");
          return sendProblem(response, status, code);
        }
        answer(response, contract, {
          permission: INFRASTRUCTURE_PERMISSION,
          grants: result.grants,
          events: result.events,
          truncated: result.truncated,
        });
        return;
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

function changeRoute(
  action: InfrastructurePermissionAction,
  options: InfrastructurePermissionOptions,
): Route {
  const contract =
    action === "granted" ? opsInfrastructurePermissionsPost : opsInfrastructureRevocationsPost;
  const input = contract.request.body!;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  const now = options.now ?? (() => new Date());
  return {
    contract,
    async handle(request, response) {
      // Step 8 answers a missing session before the route; the route keeps
      // the operator path's code for the same case.
      if (liveSessionTokenFromCookie(request.headers.cookie) === undefined) {
        return sendProblem(response, 401, "unauthenticated");
      }
      const read = await readInstitutionJson(
        request,
        response,
        [],
        contract.request.maxBodyBytes!,
        timeoutMs,
      );
      if (read === null) return;
      if (!Value.Check(input, read.value)) return sendProblem(response, 422, "invalid_input");
      const { userId } = read.value as { userId: string };
      try {
        const result =
          action === "granted"
            ? await options.store.grant(read.token, userId)
            : await options.store.revoke(read.token, userId);
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status, "unauthenticated");
          // A revocation knows no 409: the database never answers it so.
          return status === 409 && action === "revoked"
            ? sendProblem(response, 503, "unavailable")
            : sendProblem(response, status, code);
        }
        const body =
          "grantedAt" in result
            ? {
                permission: INFRASTRUCTURE_PERMISSION,
                permissionId: result.permissionId,
                userId: result.userId,
                institutionId: result.institutionId,
                grantedAt: result.grantedAt,
                changed: result.changed,
              }
            : {
                permission: INFRASTRUCTURE_PERMISSION,
                permissionId: result.permissionId,
                userId: result.userId,
                institutionId: result.institutionId,
                revokedAt: result.revokedAt,
                changed: result.changed,
              };
        const sent = answer(response, contract, body);
        if (sent && result.changed && result.permissionId !== null) {
          // The change as one action record: the operator, the permission.
          const recordAction = options.record;
          const permissionId = result.permissionId;
          const requestId = requestIdOf(response);
          // KONZ-UREDJAJ-TRAJNI-SRV: from where, the device as the server labelled it.
          if (recordAction !== undefined) {
            withDeviceLabel(
              options.deviceLabel,
              read.token,
              (label) =>
                recordAction({
                  actorKind: "account",
                  actorId: result.operatorId,
                  actorRole: "operator",
                  action: `infrastructure_permission_${action}`,
                  subjectKind: "infrastructure_permission",
                  subjectId: permissionId,
                  requestId,
                  deviceLabel: label,
                }),
              recordAction,
            );
          }
        }
        if (sent && result.changed && result.permissionId !== null && options.log !== undefined) {
          const log = options.log;
          const record = {
            time: now().toISOString(),
            event: "operator.infrastructure_permission_changed",
            requestId: requestIdOf(response),
            accountKind: "anonymous",
            fields: {
              action,
              institutionId: result.institutionId,
              userId: result.userId,
              operatorId: result.operatorId,
              permissionId: result.permissionId,
            },
          };
          void Promise.resolve()
            .then(() => log(record))
            .catch(() => undefined);
        }
        return;
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

function mineRoute({ store }: InfrastructurePermissionOptions): Route {
  const contract = infrastructurePermissionGet;
  return {
    contract,
    async handle(request, response) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      if (hasQuery(request.url ?? "")) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await store.mine(token);
        if (result.status !== "ok") {
          // The holder's check knows only 401 and 403; anything else is 503.
          if (result.status === "unauthenticated") {
            return sendProblem(response, 401, "unauthorized");
          }
          if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
          return sendProblem(response, 503, "unavailable");
        }
        answer(response, contract, {
          permission: INFRASTRUCTURE_PERMISSION,
          grantedAt: result.grantedAt,
        });
        return;
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** The four routes over one store; tests pass a fake store and a fake log. */
export function createInfrastructurePermissionRoutes(
  options: InfrastructurePermissionOptions,
): Route[] {
  return [
    listRoute(options),
    changeRoute("granted", options),
    changeRoute("revoked", options),
    mineRoute(options),
  ];
}

/** The four routes over main's application withActor; server/server.ts mounts them. */
export function createInfrastructurePermissionRoutesFor(
  main: { withActor: WithActor },
  options: Omit<InfrastructurePermissionOptions, "store"> = {},
): Route[] {
  return createInfrastructurePermissionRoutes({
    deviceLabel: createDeviceLabelReader(main.withActor),
    ...options,
    store: createInfrastructurePermissions(main.withActor),
  });
}
