// POST /api/v1/works/{documentId}/return-for-revision (work.return-for-revision.post),
// SRV-1606: the teacher returns the whole submitted work to the student for revision.
// The HTTP edge only; the rules are the database's (server/database/return-for-revision,
// migration 20261213100600). A malformed or unknown work id, and anybody who is not its
// teacher, is the same 404 (C-23); the student owner is 403; a work with no live
// submission 409; a body the contract does not accept 422; an answer outside the
// contract, or a throw, is 503 and the throw is reported.
import { Value } from "@sinclair/typebox/value";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createCommentsPublishOnWorks,
  createReturnForRevision,
  createReturnsForRevision,
  createWorkRevisionDue,
  type WithActor,
  type WorkRevisionDue,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  NO_TEACHING_RECORD,
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
  type TeachingRecord,
} from "../index.ts";

import { createOnce } from "./once.ts";
import {
  createCommentsPublishRoute,
  createReturnsForRevisionRoute,
  createSubmissionIdsRoute,
} from "./works.ts";

const BODY_TIMEOUT_MS = 5_000;

export function createReturnForRevisionRoutes(
  port: ReturnType<typeof createReturnForRevision>,
  revisionDue: WorkRevisionDue,
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  const contract = ROUTES.find((route) => route.id === "work.return-for-revision.post");
  const input = contract?.request.body;
  const answerSchema = contract?.responses.find((r) => r.status === 200)?.body;
  if (contract === undefined || input === undefined || answerSchema === undefined) {
    throw new Error("no contract work.return-for-revision.post");
  }
  const returnOnce = createOnce<Awaited<ReturnType<typeof port.returnWork>>>(
    (result) => result.status === "returned",
  );
  return [
    {
      contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (
          types?.length !== 1 ||
          types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
        ) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          contract.request.maxBodyBytes!,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        if (!Value.Check(input, json.value)) return sendProblem(response, 422, "invalid_input");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const sent = json.value as {
          comment: string;
          revisionDueAt?: string;
          expectedSubmissionId?: string;
          requestKey?: string;
        };
        try {
          const { comment, revisionDueAt, expectedSubmissionId, requestKey } = sent;
          const once = await returnOnce(
            {
              token,
              contractId: contract.id,
              requestKey,
              sent: [documentId, comment, revisionDueAt ?? null, expectedSubmissionId ?? null],
            },
            () => port.returnWork(token, documentId, comment, revisionDueAt, expectedSubmissionId),
          );
          if (once === "conflict") return sendProblem(response, 409, "conflict");
          // ARH-C1: a kept answer goes only to a teacher who may still read the work now.
          if (once.kept) {
            const access = await revisionDue.read(token, documentId);
            if (access.status === "unauthenticated") {
              return sendProblem(response, 401, "unauthorized");
            }
            if (access.status === "not_found") return sendProblem(response, 404, "not_found");
            if (access.status !== "ok") throw new Error("work access unavailable");
          }
          const { result } = once;
          switch (result.status) {
            case "unauthorized":
              return sendProblem(response, 401, "unauthorized");
            case "invalid":
              return sendProblem(response, 422, "invalid_input");
            case "not_found":
              return sendProblem(response, 404, "not_found");
            case "forbidden":
              return sendProblem(response, 403, "forbidden");
            case "not_submitted":
              return sendProblem(response, 409, "conflict");
            case "returned": {
              const answer = { ...result.value, state: "returned_for_revision" };
              if (Value.Check(answerSchema, answer)) {
                sendJson(response, 200, answer);
                if (once.kept) return;
                // KONZ-NASTAVA-SRV: the submission of the work returned to its student.
                recordTeaching(token, response, "submission_returned", "work", documentId);
                return;
              }
              reportServerError(
                "route",
                new Error("answer outside the contract"),
                requestIdOf(response),
                contract.id,
              );
            }
          }
        } catch (error) {
          if (error && typeof error === "object" && "code" in error && error.code === "ZD409") {
            return sendProblem(response, 409, "conflict");
          }
          reportServerError("route", error, requestIdOf(response), contract.id);
        }
        return sendProblem(response, 503, "unavailable");
      },
    },
  ];
}

/**
 * The route over main's application withActor, with the teacher's actions on several works of
 * one assignment (NF-N-SKUPNO-SRV): their return for revision and the publishing of the drafts.
 */
export function createReturnForRevisionRoutesFor(
  main: { withActor: WithActor },
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  const returns = createReturnsForRevision(main.withActor);
  return [
    ...createReturnForRevisionRoutes(
      createReturnForRevision(main.withActor),
      createWorkRevisionDue(main.withActor),
      recordTeaching,
    ),
    createSubmissionIdsRoute(returns),
    createReturnsForRevisionRoute(returns, recordTeaching),
    createCommentsPublishRoute(createCommentsPublishOnWorks(main.withActor)),
  ];
}

export { createCommentsPublishRoute, createReturnsForRevisionRoute } from "./works.ts";
export { bulkRoute, createReplayCache, type BulkAnswer, type ReplayCache } from "./bulk.ts";
export { createOnce } from "./once.ts";
