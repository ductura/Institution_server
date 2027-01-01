import { resolve } from "node:path";

import { Value } from "@sinclair/typebox/value";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createInputRhythm,
  createWorkAnalyticsShown,
  type InputRhythm,
  type WithActor,
} from "../../database/index.ts";
import {
  AUTOTYPER_RULE,
  evaluateAutotyper,
  readAutotyperSettingFile,
  type AutotyperSetting,
} from "../../review-flags/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

// GET /api/v1/works/{documentId}/autotyper-flag (A1-AUTOTIPKAC-ZASTAVICA,
// owner's decision C14 of 30. 11. 2026.). The session decides who asks; the
// rhythm's own read (app.input_rhythm_read) decides whether the caller owns or
// reads the work, so another's, an unknown and a malformed work read the same
// 404 (C-23), and the teacher's switch of the rhythm holds (switched off,
// there are no bursts and nothing is judged). The institution's setting
// (config/faculties/<faculty>/autotyper-flag.json, off by default) decides
// whether the rule runs at all, and the teacher's switch of the course (EF-217)
// whether its answer is shown; either off reads the same. The answer is a signal for the teacher's
// review, never a verdict, and is checked against its contract before it leaves.
const ROUTE = ROUTES.find((route) => route.id === "work.autotyper-flag.get");
const BODY = ROUTE?.responses.find((response) => response.status === 200)?.body;
if (ROUTE === undefined || BODY === undefined)
  throw new Error("no contract work.autotyper-flag.get");

/** The institution's slug of the session, null when none; "unavailable" when the database fails. */
export type SlugReader = (token: string) => Promise<string | null | "unavailable">;

export type AutotyperFlagRouteOptions = {
  readonly rhythm: Pick<InputRhythm, "read">;
  readonly readSlug: SlugReader;
  /** The setting of an institution by its slug; off unless its file says on. */
  readonly setting: (slug: string | null) => AutotyperSetting;
  /** Whether the course of the work shows the flag (EF-217). */
  readonly shown: (token: string, documentId: string) => Promise<boolean | "unavailable">;
};

const OFF = {
  enabled: false,
  rule: AUTOTYPER_RULE,
  forReview: false,
  burstsChecked: 0,
  machineLikeBursts: 0,
} as const;

export function createAutotyperFlagRoute(options: AutotyperFlagRouteOptions): Route {
  const unavailable = (response: Parameters<Route["handle"]>[1], reason: string) => {
    reportServerError("route", new Error(reason), requestIdOf(response), ROUTE!.id);
    sendProblem(response, 503, "unavailable");
  };
  return {
    contract: ROUTE!,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const id = workIdFromPath(params?.documentId ?? "");
      if (id === null || !isWorkId(id)) return sendProblem(response, 404, "not_found");
      const read = await options.rhythm.read(token, id);
      if (read.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (read.status === "not_found" || read.status === "invalid") {
        return sendProblem(response, 404, "not_found");
      }
      if (read.status !== "ok") return unavailable(response, read.status);
      const slug = await options.readSlug(token);
      if (slug === "unavailable") return unavailable(response, "slug");
      const shown = options.setting(slug).enabled && (await options.shown(token, id));
      if (shown === "unavailable") return unavailable(response, "switch of the course");
      const value = shown
        ? { enabled: true, rule: AUTOTYPER_RULE, ...evaluateAutotyper(read.bursts) }
        : OFF;
      if (!Value.Check(BODY!, value)) return unavailable(response, "answer outside the contract");
      sendJson(response, 200, value);
    },
  };
}

const SLUG_QUERY = `SELECT app.current_institution_slug() AS slug`;

/** The slug of the session's institution, read in the caller's own transaction. */
export function createSlugReader(withActor: WithActor): SlugReader {
  return async (token) => {
    try {
      const rows = await withActor(
        token,
        async (tx) => (await tx.query<{ slug: unknown }>(SLUG_QUERY)).rows,
      );
      const slug = rows.length === 1 ? rows[0]!.slug : null;
      return typeof slug === "string" ? slug : null;
    } catch {
      return "unavailable";
    }
  };
}

export function createAutotyperFlagRouteFor(
  { withActor }: { withActor: WithActor },
  root: string = resolve("config/faculties"),
): Route {
  const shown = createWorkAnalyticsShown(withActor);
  return createAutotyperFlagRoute({
    rhythm: createInputRhythm(withActor),
    readSlug: createSlugReader(withActor),
    setting: (slug) => readAutotyperSettingFile(root, slug),
    shown: (token, id) => shown(token, id, "autotyper_flag"),
  });
}
