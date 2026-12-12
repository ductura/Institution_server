// SRV-STANJE-APP (Daniel 10. 12. 2026., Ductus#2064): the application switch.
//   GET /api/v1/app-state      platform.app-state.get, anyone, no session:
//       the state, the public message and when it was set. One read answers
//       every caller of this process for APP_STATE_CACHE_MS; a failed read is
//       not kept, so the next caller asks again.
//   GET /api/v1/ops/app-state  ops.app-state.get, the operator: the state read
//       now and the newest changes of the log, reason and who included.
//   PUT /api/v1/ops/app-state  ops.app-state.put, the operator switches:
//       {state, reason, message?}. The reason is required and kept only in
//       the log; every switch is one appended row of the log (the database
//       decides who: identity.platform_operator) and runs through the
//       operator trail (SIG-OPERATER-TRAG): one admin.action record with the
//       outcome, without the reason, and no switch when that record cannot
//       be made.
// The two operator routes are operator paths: step 8 of the pipeline lets
// only a listed operator with a confirmed second factor reach them, and the
// origin layer checks the PUT before. An answer outside the contract, or a
// throw, is 503 and the throw is reported.
import type { IncomingMessage } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  APP_STATE_CACHE_MS,
  appStateGet,
  opsAppStateGet,
  opsAppStatePut,
} from "../../contracts/index.ts";
import {
  createDeviceLabelReader,
  createAppStateStore,
  type DeviceLabelReader,
  type AppStateLogRow,
  type AppStateRead,
  type AppStateStore,
  type WithActor,
} from "../../database/index.ts";
import type { ActionRecorder } from "../../log/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type OperatorTrail,
  type Route,
  withDeviceLabel,
} from "../index.ts";

import { isMessage, isReason } from "./rules.ts";

const BODY_TIMEOUT_MS = 5_000;
const PUBLIC_BODY = appStateGet.responses[0]!.body!;
const LOG_BODY = opsAppStateGet.responses[0]!.body!;
const SWITCH_BODY = opsAppStatePut.responses[0]!.body!;
const SWITCH_INPUT = opsAppStatePut.request.body!;

const REFUSALS: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["unauthenticated", [401, "unauthenticated"]],
  ["forbidden", [403, "forbidden"]],
  ["invalid_input", [422, "invalid_input"]],
  ["conflict", [409, "conflict"]],
] as const);

const refusalOf = (status: string): readonly [number, string] =>
  REFUSALS.get(status) ?? [503, "unavailable"];

export type AppStateRoutesOptions = {
  readonly store: AppStateStore;
  /** Session activity for an accepted switch (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
  /** The operator trail every switch runs through (SIG-OPERATER-TRAG). */
  readonly trail: OperatorTrail;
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
  /** For tests: a monotonic clock in milliseconds, performance.now by default. */
  readonly monotonic?: () => number;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

const publicOf = (read: AppStateRead) => ({
  state: read.state,
  message: read.message,
  changedAt: read.changedAt === null ? null : read.changedAt.toISOString(),
});

const changeOf = (row: AppStateLogRow) => ({
  changeId: row.changeId,
  state: row.state,
  message: row.message,
  reason: row.reason,
  changedAt: row.changedAt.toISOString(),
  actorId: row.actorId,
  actorInstitutionId: row.actorInstitutionId,
});

/** Any query parameter at all: these routes take none. */
function hasQuery(request: IncomingMessage): boolean {
  const target = request.url ?? "";
  const at = target.indexOf("?");
  return at >= 0 && new URLSearchParams(target.slice(at + 1)).size > 0;
}

/** A request a browser marks as coming from another site never reaches an operator read. */
function crossSite(request: IncomingMessage): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site !== undefined && (site.length !== 1 || site[0] !== "same-origin");
}

/**
 * The public read, shared by every caller of this process for
 * APP_STATE_CACHE_MS, one read at a time; `forget` drops the kept answer so
 * this process shows a switch it made at once.
 */
function cachedRead(store: AppStateStore, monotonic: () => number) {
  let kept: { at: number; read: AppStateRead } | undefined;
  let pending: Promise<AppStateRead> | undefined;
  let generation = 0;
  return {
    get(): Promise<AppStateRead> {
      const age = kept === undefined ? -1 : monotonic() - kept.at;
      // A negative age (a clock that went back) is expired too.
      if (kept !== undefined && age >= 0 && age < APP_STATE_CACHE_MS) {
        return Promise.resolve(kept.read);
      }
      if (pending !== undefined) return pending;
      const asked = generation;
      const at = monotonic();
      const reading = store.read().then((answer) => {
        // A switch made while this read ran may be newer than its answer.
        if (asked === generation) kept = { at, read: answer };
        return answer;
      });
      pending = reading;
      // A later read (after forget) is never cleared by this one.
      const clear = () => {
        if (pending === reading) pending = undefined;
      };
      reading.then(clear, clear);
      return reading;
    },
    forget(): void {
      generation += 1;
      kept = undefined;
      pending = undefined;
    },
  };
}

/** The three routes over one store; tests pass a fake store. */
export function createAppStateRoutes(options: AppStateRoutesOptions): Route[] {
  const { store } = options;
  const monotonic = options.monotonic ?? (() => performance.now());
  const timeoutMs = options.timeoutMs ?? BODY_TIMEOUT_MS;
  const cache = cachedRead(store, monotonic);

  const read: Route = {
    contract: appStateGet,
    async handle(request, response) {
      if (hasQuery(request)) return sendProblem(response, 422, "invalid_input");
      try {
        const body = publicOf(await cache.get());
        if (Value.Check(PUBLIC_BODY, body)) return sendJson(response, 200, body);
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          appStateGet.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), appStateGet.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  const log: Route = {
    contract: opsAppStateGet,
    async handle(request, response) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthenticated");
      if (hasQuery(request)) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await store.changes(token);
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status);
          return sendProblem(response, status, code);
        }
        const body = { current: publicOf(result.current), changes: result.changes.map(changeOf) };
        if (Value.Check(LOG_BODY, body)) return sendJson(response, 200, body);
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          opsAppStateGet.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), opsAppStateGet.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  const write: Route = {
    contract: opsAppStatePut,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthenticated");
      const types = request.headersDistinct["content-type"];
      if (
        types?.length !== 1 ||
        types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
      ) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(request, opsAppStatePut.request.maxBodyBytes!, timeoutMs);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      const input = json.value;
      if (!Value.Check(SWITCH_INPUT, input) || !isReason(input.reason)) {
        return sendProblem(response, 422, "invalid_input");
      }
      const message = input.message ?? null;
      if (message !== null && !isMessage(message)) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const traced = await options.trail(
          token,
          response,
          { accountKind: "operator", action: "change_app_state" },
          () => store.switch(token, input.state, input.reason, message),
          (switched) => switched.status === "ok",
        );
        if ("refused" in traced) {
          return traced.refused === 401
            ? sendProblem(response, 401, "unauthenticated")
            : sendProblem(response, 503, "unavailable");
        }
        const result = traced.ran;
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status);
          return sendProblem(response, status, code);
        }
        // This process shows its own switch at once; the others within the cache time.
        cache.forget();
        const body = { change: changeOf(result.change) };
        if (Value.Check(SWITCH_BODY, body)) {
          sendJson(response, 200, body);
          if (options.recordActivity !== undefined) {
            void options.recordActivity(token).catch(() => undefined);
          }
          // The switch as one action record: the operator, the row of the log.
          const recordAction = options.record;
          const change = result.change;
          const requestId = requestIdOf(response);
          // KONZ-UREDJAJ-TRAJNI-SRV: from where, the device as the server labelled it.
          if (recordAction !== undefined) {
            withDeviceLabel(
              options.deviceLabel,
              token,
              (label) =>
                recordAction({
                  actorKind: "account",
                  actorId: change.actorId,
                  actorRole: "operator",
                  action: "app_state_changed",
                  subjectKind: "app_state_change",
                  subjectId: change.changeId,
                  requestId,
                  deviceLabel: label,
                }),
              recordAction,
            );
          }
          return;
        }
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          opsAppStatePut.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), opsAppStatePut.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  return [read, log, write];
}

/** The three routes over main's application withActor; server/server.ts mounts them. */
export function createAppStateRoutesFor(
  main: { withActor: WithActor },
  options: Omit<AppStateRoutesOptions, "store" | "recordActivity">,
): Route[] {
  return createAppStateRoutes({
    deviceLabel: createDeviceLabelReader(main.withActor),
    ...options,
    store: createAppStateStore(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
