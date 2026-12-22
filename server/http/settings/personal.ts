// POST-SRV-OSOBNO-TEMELJ (Daniel 12. 12. 2026., settings and sounds): GET and
// PATCH /api/v1/settings/personal over settings.value at the personal level.
// The person is the session's: no route takes a user id, so nobody reads or
// writes another person's rows. PATCH checks the whole set against the
// contract and the personal catalogue before the database (422 for any wrong
// item, nothing written), then writes every key in one transaction, all or
// none (server/database/settings/personal.ts). Origin is pipeline step 7.
// POST-SRV-NASTAVNIK-ZADANO: a set with a teacher.* key from a caller without
// the confirmed teacher role is refused whole, 422 as the contract's refusal
// of an item, before the write. POST-SRV-OPERATER-OSOBNO: the same for a set
// with an operator.* key from a caller who is no network engineer.
import type { IncomingMessage } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import {
  createMyAccountReader,
  createTeacherAccessReader,
  readPersonalSettings,
  type WithActor,
  writePersonalSettings,
} from "../../database/index.ts";
import { operatorKeysCheck, personalWritesOf, teacherKeysCheck } from "../../roles/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  type Route,
  sendJson,
  sendProblem,
} from "../index.ts";

const contractOf = (id: string) => {
  const found = ROUTES.find((route) => route.id === id);
  const body = found?.responses.find((response) => response.status === 200)?.body;
  if (found === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract: found, body };
};
const GET = contractOf("settings.personal.get");
const PATCH = contractOf("settings.personal.patch");

export const PERSONAL_PATCH_MAX_BYTES = PATCH.contract.request.maxBodyBytes ?? 8192;
export const PERSONAL_PATCH_TIMEOUT_MS = 5_000;

/** Content-Type exactly once, media type application/json. */
function isJson(request: IncomingMessage): boolean {
  const values = request.headersDistinct["content-type"];
  return (
    values?.length === 1 && values[0]?.split(";")[0]?.trim().toLowerCase() === "application/json"
  );
}

export type PersonalSettingsOptions = {
  readonly withActor: WithActor;
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

export function createPersonalSettingsRoutes(options: PersonalSettingsOptions): readonly Route[] {
  const { withActor } = options;
  const teacherAccess = createTeacherAccessReader(withActor);
  const readAccount = createMyAccountReader(withActor);
  const timeoutMs = options.timeoutMs ?? PERSONAL_PATCH_TIMEOUT_MS;
  return [
    {
      contract: GET.contract,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        try {
          const read = await readPersonalSettings(withActor, token);
          if (read.status !== "read") return sendProblem(response, 401, "unauthorized");
          const body = { values: read.values };
          if (!Value.Check(GET.body, body)) throw new Error("invalid personal settings answer");
          sendJson(response, 200, body);
        } catch (error) {
          reportServerError("route", error, requestIdOf(response), GET.contract.id);
          sendProblem(response, 503, "unavailable");
        }
      },
    },
    {
      contract: PATCH.contract,
      async handle(request, response) {
        // Refusals before the whole body was read close the connection (refuse).
        if (!isJson(request)) return refuse(response, 415, "unsupported_media_type");
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const raw = await readBodyWithLimit(request, PERSONAL_PATCH_MAX_BYTES, timeoutMs);
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const parsed = parseJson(raw.bytes);
        if (!parsed.ok) return sendProblem(response, 400, "invalid_json");
        const writes = personalWritesOf(parsed.value);
        if (!writes.ok) return sendProblem(response, 422, "invalid_input");
        try {
          const keys = writes.value.map((write) => write.key);
          const role = await teacherKeysCheck(token, keys, teacherAccess);
          if (role === "unauthenticated") return sendProblem(response, 401, "unauthorized");
          if (role !== "allowed") return sendProblem(response, 422, "invalid_input");
          const operator = await operatorKeysCheck(token, keys, readAccount);
          if (operator === "unauthenticated") return sendProblem(response, 401, "unauthorized");
          // The contract of this route has no 403 for a role (contracts:breaking).
          if (operator !== "allowed") return sendProblem(response, 422, "invalid_input");
          const done = await writePersonalSettings(withActor, token, writes.value);
          switch (done.status) {
            case "unauthenticated":
              return sendProblem(response, 401, "unauthorized");
            case "bound_crossed":
              return sendProblem(response, 409, "bound_crossed");
            case "invalid":
              return sendProblem(response, 422, "invalid_input");
            case "saved": {
              const body = { values: done.values, changed: done.changed };
              if (!Value.Check(PATCH.body, body))
                throw new Error("invalid personal settings answer");
              return sendJson(response, 200, body);
            }
          }
        } catch (error) {
          reportServerError("route", error, requestIdOf(response), PATCH.contract.id);
          sendProblem(response, 503, "unavailable");
        }
      },
    },
  ];
}

/** The routes server/server.ts mounts, over main's application withActor. */
export function createPersonalSettingsRoutesFor(main: {
  readonly withActor: WithActor;
}): readonly Route[] {
  return createPersonalSettingsRoutes({ withActor: main.withActor });
}
