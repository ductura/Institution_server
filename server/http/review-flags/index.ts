import { resolve } from "node:path";

import { Value } from "@sinclair/typebox/value";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createReviewFlagsReader,
  type ReviewFlagsReader,
  type WithActor,
} from "../../database/index.ts";
import {
  evaluateReviewFlags,
  readReviewFlagsSettingFile,
  REVIEW_FLAGS_RULE,
  type ReviewFlagsSetting,
} from "../../review-flags/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { createSlugReader, type SlugReader } from "../autotyper-flag/index.ts";
import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

// GET /api/v1/works/{documentId}/review-flags (IDE-F3-SRV-ZASTAVICE-PRAGOVI,
// Ductus#2074). The session decides who asks; the database readers decide
// whether the caller reads the work, and the route is the teacher's: the
// student who owns it, another's, an unknown and a malformed work read the
// same 404 (C-23). The threshold of pasted text is the faculty's threshold of
// pasted_unknown; the thresholds of fast writing and few revisions come from
// config/faculties/<faculty>/review-flags.json (none by default). The class
// average leaves only from five students (server/review-flags). The answer is
// a signal for review, never a verdict, and is checked against its contract
// before it leaves; anything else is 503 and reported.
const ROUTE = ROUTES.find((route) => route.id === "work.review-flags.get");
const BODY = ROUTE?.responses.find((response) => response.status === 200)?.body;
if (ROUTE === undefined || BODY === undefined) throw new Error("no contract work.review-flags.get");

export type ReviewFlagsRouteOptions = {
  readonly read: ReviewFlagsReader;
  readonly readSlug: SlugReader;
  /** The thresholds of an institution by its slug; none unless its file sets them. */
  readonly setting: (slug: string | null) => ReviewFlagsSetting;
};

export function createReviewFlagsRoute(options: ReviewFlagsRouteOptions): Route {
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
      const facts = await options.read(token, id);
      if (facts.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (facts.status === "not_found") return sendProblem(response, 404, "not_found");
      if (facts.status !== "ok") return unavailable(response, facts.status);
      const slug = await options.readSlug(token);
      if (slug === "unavailable") return unavailable(response, "slug");
      const setting = options.setting(slug);
      const body = {
        rule: REVIEW_FLAGS_RULE,
        flags: evaluateReviewFlags(
          facts.own,
          {
            pastedPercent: facts.pastedThresholdPercent,
            fastWritingInputsPerMinute: setting.fastWritingInputsPerMinute,
            fewRevisionsChanges: setting.fewRevisionsChanges,
          },
          facts.classmates,
        ),
      };
      if (!Value.Check(BODY!, body)) return unavailable(response, "answer outside the contract");
      sendJson(response, 200, body);
    },
  };
}

export function createReviewFlagsRouteFor(
  { withActor }: { withActor: WithActor },
  root: string = resolve("config/faculties"),
): Route {
  return createReviewFlagsRoute({
    read: createReviewFlagsReader(withActor),
    readSlug: createSlugReader(withActor),
    setting: (slug) => readReviewFlagsSettingFile(root, slug),
  });
}
