import { Value } from "@sinclair/typebox/value";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  isWorkId,
  REPORT_EXCLUSION_TEXT_MAX,
  reportExclusionRestorePost,
  reportExclusionsGet,
  reportExclusionsPost,
  workIdFromPath,
} from "../../contracts/index.ts";
import {
  createReportExclusions,
  type ReportExclusionInput,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

// GET and POST /api/v1/works/{documentId}/report-exclusions and POST
// /api/v1/works/{documentId}/report-exclusions/{exclusionId}/restore
// (IZVJ-UKLONI-IZVOR-SRV): a teacher of a work excludes an item of its report
// (a range of origin or a finding of the match with the assistant) with a
// required reason and restores it; the owner and the readers read the same
// record. The session decides who asks; app.exclude_from_report,
// app.restore_to_report and app.report_exclusions decide the relation. The
// owner writing, anyone without the relation, another's, an unknown and a
// malformed work, and an item or exclusion that is not there read the same
// 404 (C-23). The report itself is never changed.
const LIST_BODY = reportExclusionsGet.responses.find((response) => response.status === 200)!.body!;
const EXCLUDE_BODY = reportExclusionsPost.responses.find(
  (response) => response.status === 201,
)!.body!;
const RESTORE_BODY = reportExclusionRestorePost.responses.find(
  (response) => response.status === 200,
)!.body!;

const BODY_TIMEOUT_MS = 5_000;
const BIDI = /[\u202A-\u202E\u2066-\u2069]/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** NFC, no control character but newline and tab, no bidirectional control, not blank, at most 2000 code points. */
export function isCleanReason(value: string): boolean {
  return (
    value === value.normalize("NFC") &&
    !/\p{Cc}/u.test(value.replace(/[\n\t]/gu, "")) &&
    !BIDI.test(value) &&
    /\S/u.test(value) &&
    [...value].length <= REPORT_EXCLUSION_TEXT_MAX
  );
}

/** A segment reference: no control character, NFC, no bidirectional control. */
function isCleanRef(value: string): boolean {
  return value === value.normalize("NFC") && !/\p{Cc}/u.test(value) && !BIDI.test(value);
}

function jsonType(request: IncomingMessage): boolean {
  const types = request.headersDistinct["content-type"];
  return (
    types?.length === 1 && types[0]?.split(";")[0]?.trim().toLowerCase() === "application/json"
  );
}

function unavailable(response: ServerResponse, route: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

function workOf(segment: string | undefined): string | null {
  const id = workIdFromPath(segment ?? "");
  return id !== null && isWorkId(id) ? id : null;
}

type Read =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly done: true };

/** The guard, the media type, the size and the JSON of a write; a refusal is sent here. */
export async function readJson(
  request: IncomingMessage,
  response: ServerResponse,
  maxBodyBytes: number,
): Promise<Read> {
  if (!jsonType(request)) {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false, done: true };
  }
  const raw = await readBodyWithLimit(request, maxBodyBytes, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return { ok: false, done: true };
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return { ok: false, done: true };
  }
  return { ok: true, value: json.value };
}

export function createReportExclusionRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const exclusions = createReportExclusions(withActor);
  return [
    {
      contract: reportExclusionsGet,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workOf(params?.documentId);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await exclusions.list(token, documentId);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "not_found" || result.status === "invalid") {
          return sendProblem(response, 404, "not_found");
        }
        if (result.status !== "ok") {
          return unavailable(response, reportExclusionsGet.id, new Error(result.status));
        }
        const body = { exclusions: result.exclusions };
        if (!Value.Check(LIST_BODY, body)) {
          return unavailable(response, reportExclusionsGet.id, new Error("invalid exclusions"));
        }
        sendJson(response, 200, body);
      },
    },
    {
      contract: reportExclusionsPost,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const read = await readJson(request, response, reportExclusionsPost.request.maxBodyBytes!);
        if (!read.ok) return;
        if (!Value.Check(reportExclusionsPost.request.body!, read.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const input = read.value as ReportExclusionInput;
        if (
          !isCleanReason(input.text) ||
          (input.target.kind === "origin_segment" && input.target.end <= input.target.start) ||
          (input.target.kind === "assistant_match" && !isCleanRef(input.target.segmentRef))
        ) {
          return sendProblem(response, 422, "invalid_input");
        }
        const documentId = workOf(params?.documentId);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await exclusions.exclude(token, documentId, input);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "not_found") return sendProblem(response, 404, "not_found");
        if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
        if (result.status === "conflict") return sendProblem(response, 409, "conflict");
        if (result.status !== "ok") {
          return unavailable(response, reportExclusionsPost.id, new Error(result.status));
        }
        if (!Value.Check(EXCLUDE_BODY, result.exclusion)) {
          return unavailable(response, reportExclusionsPost.id, new Error("invalid exclusion"));
        }
        sendJson(response, 201, result.exclusion);
      },
    },
    {
      contract: reportExclusionRestorePost,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const read = await readJson(
          request,
          response,
          reportExclusionRestorePost.request.maxBodyBytes!,
        );
        if (!read.ok) return;
        if (!Value.Check(reportExclusionRestorePost.request.body!, read.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const { text } = read.value as { text: string };
        const exclusionId = params?.exclusionId ?? "";
        if (!isCleanReason(text) || !UUID.test(exclusionId)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const documentId = workOf(params?.documentId);
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await exclusions.restore(token, documentId, exclusionId, text);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "not_found") return sendProblem(response, 404, "not_found");
        if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
        if (result.status === "conflict") return sendProblem(response, 409, "conflict");
        if (result.status !== "ok") {
          return unavailable(response, reportExclusionRestorePost.id, new Error(result.status));
        }
        if (!Value.Check(RESTORE_BODY, result.exclusion)) {
          return unavailable(
            response,
            reportExclusionRestorePost.id,
            new Error("invalid exclusion"),
          );
        }
        sendJson(response, 200, result.exclusion);
      },
    },
  ];
}
