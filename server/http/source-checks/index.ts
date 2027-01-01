// The recorded checks of the sources of a work (docs/contracts/source-checks-v1.md, R-8):
//   POST /api/v1/works/{documentId}/sources/{sourceId}/checks  asks the catalogues and records
//   GET  /api/v1/works/{documentId}/source-checks              every check, oldest first
// The database decides who may. Nothing leaves the server before the source is known
// to be the caller's, and the same gate as the other catalogue routes holds (D-201,
// D-232): the local fake identity only, until the DPIA.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  isWorkId,
  workIdFromPath,
  workSourceCheckPost,
  workSourceChecksGet,
} from "../../contracts/index.ts";
import {
  createMyAccountReader,
  createSourceChecks,
  type SourceCheckOutcome,
  type SourceRetraction,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  type CitationCheck,
  createCitationCheck,
  storedSourceReference,
} from "../../source-lookup/index.ts";
import {
  CROSSREF_GATE,
  OPENALEX_GATE,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const RECORDED = workSourceCheckPost.responses[0].body;
const LISTED = workSourceChecksGet.responses[0].body;
const { sourceId: SOURCE_ID } = workSourceCheckPost.request.params.properties;
const CONTACT = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/u;

const REFUSED = {
  unauthenticated: [401, "unauthorized"],
  ["not_found"]: [404, "not_found"],
  ["invalid_input"]: [422, "invalid_input"],
  unavailable: [503, "unavailable"],
} as const;

function refuse(response: ServerResponse, status: keyof typeof REFUSED) {
  const [code, problem] = REFUSED[status];
  sendProblem(response, code, problem);
}

/** What is recorded of an answer; a catalogue that did not answer is an outcome too. */
function recordOf(
  result: Exclude<Awaited<ReturnType<CitationCheck["verify"]>>, { kind: "limited" }>,
): [SourceCheckOutcome, SourceRetraction | null] {
  if (result.kind !== "answer") return ["unavailable", null];
  switch (result.verdict) {
    case "found":
      return ["found", result.retraction?.kind ?? null];
    case "weak":
      return ["weak", null];
    case "not-found":
      return ["not_found", null];
    case "not-indexed":
      return ["not_indexed", null];
  }
}

export function createSourceCheckRoutesFor(
  main: { withActor: WithActor },
  env: NodeJS.ProcessEnv,
  fetcher: typeof fetch = fetch,
): Route[] {
  const contact = env.SOURCE_LOOKUP_CONTACT;
  const enabled =
    env.NODE_ENV === "development" &&
    env.DUCTUS_AUTH_PROVIDER === "fake-oidc" &&
    contact !== undefined &&
    contact.length <= 254 &&
    CONTACT.test(contact);
  const check = enabled
    ? createCitationCheck(contact, {
        fetcher,
        crossrefGate: CROSSREF_GATE,
        openAlexGate: OPENALEX_GATE,
      })
    : undefined;
  const checks = createSourceChecks(main.withActor);
  const readAccount = createMyAccountReader(main.withActor);

  return [
    {
      contract: workSourceCheckPost,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        const sourceId = params?.sourceId;
        if (documentId === null || !isWorkId(documentId) || !Value.Check(SOURCE_ID, sourceId)) {
          return sendProblem(response, 404, "not_found");
        }
        const subject = await checks.subject(token, documentId, sourceId);
        if (subject.status !== "ok") return refuse(response, subject.status);
        const reference = storedSourceReference(subject.record, subject.doi);
        if (reference === null) return sendProblem(response, 422, "invalid_input");

        const account = await readAccount(token).catch(() => null);
        if (account === null) return sendProblem(response, 503, "unavailable");
        if (!account.ok) return sendProblem(response, 401, "unauthorized");
        if (check === undefined) return sendProblem(response, 503, "unavailable");
        if (
          account.value.institution.slug !== "demo-fakultet" ||
          !account.value.roles.includes("student")
        ) {
          return sendProblem(response, 403, "forbidden");
        }

        const result = await check.verify(reference);
        if (result.kind === "limited") {
          response.setHeader("Retry-After", String(result.retryAfter));
          return sendProblem(response, 429, "too_many_requests");
        }
        const recorded = await checks.record(token, documentId, sourceId, ...recordOf(result));
        if (recorded.status !== "ok") return refuse(response, recorded.status);
        if (!Value.Check(RECORDED, recorded.check)) {
          const reason = new Error("answer outside the contract");
          reportServerError("route", reason, requestIdOf(response), workSourceCheckPost.id);
          return sendProblem(response, 503, "unavailable");
        }
        sendJson(response, 201, recorded.check);
      },
    },
    {
      contract: workSourceChecksGet,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null || !isWorkId(documentId)) {
          return sendProblem(response, 404, "not_found");
        }
        const { status, ...body } = await checks.list(token, documentId);
        if (status === "unauthenticated" || status === "not_found") {
          return refuse(response, status);
        }
        if (status !== "ok" || !Value.Check(LISTED, body)) {
          const reason = new Error(status === "ok" ? "answer outside the contract" : "unavailable");
          reportServerError("route", reason, requestIdOf(response), workSourceChecksGet.id);
          return sendProblem(response, 503, "unavailable");
        }
        sendJson(response, 200, body);
      },
    },
  ];
}
