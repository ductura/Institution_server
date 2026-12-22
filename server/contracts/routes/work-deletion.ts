import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./collaboration.ts";
import { MUTATION_GUARD } from "./shared.ts";

// ARH-D2 (decision D-299): the trash of a student's drafts and the decided
// deletion of a submitted work, over the RPCs of migration 20261226380000. No
// route erases anything: a trashed draft gets a purge deadline and an approved
// request is a decision with its trail. A work that does not exist and one the
// caller may not touch are the same 404.

/** Lowercase UUID, as PostgreSQL writes uuid. */
const Id = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** Any-case UUID of the path; the handler lower-cases it. */
const RequestIdParam = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});
/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
/**
 * work_deletion_request.reason: 1 to 1000 code points (char_length in the
 * CHECK), not all blank and without NUL, which PostgreSQL text cannot hold.
 */
const ReasonInput = Type.String({
  pattern:
    "^(?=[\\s\\S]*\\S)(?:[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]|[^\\u0000\\uD800-\\uDFFF]){1,1000}(?![\\s\\S])",
});
const Reason = Type.String({ minLength: 1 });

const NO_STORE = ["cache-control"];
const READ_ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(503, "unavailable"),
];
const WRITE_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
  error(404, "not_found"),
  error(409, "conflict"),
  error(503, "unavailable"),
];

export const workTrashPost = defineRoute({
  id: "student.work-trash.post",
  method: "POST",
  path: "/api/v1/student/works/{documentId}/trash",
  inventory: "app/api/student/works/[documentId]/trash/route.ts",
  access: "student_owner",
  summary:
    "Puts the caller's own draft in the trash until purgeAfter; repeated, it answers already_trashed with the first deadline. A submitted work is 409; a work that is not the caller's is 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({}),
  },
  responses: [
    {
      status: 200,
      description: "the draft is in the trash",
      body: closed({
        outcome: Type.Union([Type.Literal("trashed"), Type.Literal("already_trashed")]),
        purgeAfter: Instant,
      }),
      headers: NO_STORE,
    },
  ],
  errors: WRITE_ERRORS,
});

export const workRestorePost = defineRoute({
  id: "student.work-restore.post",
  method: "POST",
  path: "/api/v1/student/works/{documentId}/restore",
  inventory: "app/api/student/works/[documentId]/restore/route.ts",
  access: "student_owner",
  summary:
    "Takes the caller's own draft out of the trash. A draft that is not in the trash is 409, one past its deadline is 410; a work that is not the caller's is 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({}),
  },
  responses: [
    {
      status: 200,
      description: "the draft is out of the trash",
      body: closed({ outcome: Type.Literal("restored") }),
      headers: NO_STORE,
    },
  ],
  errors: [...WRITE_ERRORS, error(410, "not_allowed")],
});

export const studentTrashGet = defineRoute({
  id: "student.trash.get",
  method: "GET",
  path: "/api/v1/student/trash",
  inventory: "app/api/student/trash/route.ts",
  access: "student",
  summary:
    "The caller's own drafts in the trash, newest first, with the ones past their deadline; another user's drafts are never listed.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the drafts, possibly none",
      body: closed({
        drafts: Type.Array(closed({ documentId: WorkId, trashedAt: Instant, purgeAfter: Instant })),
      }),
      headers: NO_STORE,
    },
  ],
  errors: READ_ERRORS,
});

export const workDeletionRequestPost = defineRoute({
  id: "student.work-deletion-request.post",
  method: "POST",
  path: "/api/v1/student/works/{documentId}/deletion-requests",
  inventory: "app/api/student/works/[documentId]/deletion-requests/route.ts",
  access: "student_owner",
  summary:
    "Asks the institution to decide on the deletion of the caller's own submitted work; while a request stands, it answers that request. A work never submitted is 409; a work that is not the caller's is 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    // 1000 code points, each at most a 12-byte JSON surrogate-pair escape.
    maxBodyBytes: 16_384,
    body: closed({ reason: ReasonInput }),
  },
  responses: [
    {
      status: 200,
      description: "the request that stands for the work",
      body: closed({
        outcome: Type.Union([
          Type.Literal("requested"),
          Type.Literal("already_pending"),
          Type.Literal("already_approved"),
        ]),
        requestId: Id,
      }),
      headers: NO_STORE,
    },
  ],
  errors: WRITE_ERRORS,
});

export const studentDeletionRequestsGet = defineRoute({
  id: "student.deletion-requests.get",
  method: "GET",
  path: "/api/v1/student/deletion-requests",
  inventory: "app/api/student/deletion-requests/route.ts",
  access: "student",
  summary: "The caller's own deletion requests with their decisions, newest first.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the requests, possibly none",
      body: closed({
        requests: Type.Array(
          closed({
            requestId: Id,
            documentId: WorkId,
            reason: Reason,
            state: Type.Union([
              Type.Literal("pending"),
              Type.Literal("approved"),
              Type.Literal("rejected"),
            ]),
            createdAt: Instant,
            /** Null while the request waits for a decision. */
            decidedAt: Type.Union([Instant, Type.Null()]),
          }),
        ),
      }),
      headers: NO_STORE,
    },
  ],
  errors: READ_ERRORS,
});

export const institutionDeletionRequestsGet = defineRoute({
  id: "institution.deletion-requests.get",
  method: "GET",
  path: "/api/v1/institution/deletion-requests",
  inventory: "app/api/institution/deletion-requests/route.ts",
  access: "institution_admin",
  summary:
    "The deletion requests of the caller's institution that wait for a decision, oldest first, for a confirmed administrator.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the pending requests, possibly none",
      body: closed({
        requests: Type.Array(
          closed({
            requestId: Id,
            documentId: WorkId,
            requesterId: Id,
            reason: Reason,
            createdAt: Instant,
          }),
        ),
      }),
      headers: NO_STORE,
    },
  ],
  errors: READ_ERRORS,
});

const DECISION_REQUEST = {
  params: closed({ requestId: RequestIdParam }),
  contentType: "application/json",
  maxBodyBytes: 1024,
  body: closed({}),
} as const;

export const institutionDeletionRequestApprovePost = defineRoute({
  id: "institution.deletion-request-approve.post",
  method: "POST",
  path: "/api/v1/institution/deletion-requests/{requestId}/approve",
  inventory: "app/api/institution/deletion-requests/[requestId]/approve/route.ts",
  access: "institution_admin",
  summary:
    "Approves a pending deletion request of the caller's institution. It records the decision and erases nothing. A decided request is 409; another institution's request is 404.",
  request: DECISION_REQUEST,
  responses: [
    {
      status: 200,
      description: "the request is approved",
      body: closed({ outcome: Type.Literal("approved") }),
      headers: NO_STORE,
    },
  ],
  errors: [...WRITE_ERRORS, error(403, "forbidden")],
});

export const institutionDeletionRequestRejectPost = defineRoute({
  id: "institution.deletion-request-reject.post",
  method: "POST",
  path: "/api/v1/institution/deletion-requests/{requestId}/reject",
  inventory: "app/api/institution/deletion-requests/[requestId]/reject/route.ts",
  access: "institution_admin",
  summary:
    "Rejects a pending deletion request of the caller's institution. A decided request is 409; another institution's request is 404.",
  request: DECISION_REQUEST,
  responses: [
    {
      status: 200,
      description: "the request is rejected",
      body: closed({ outcome: Type.Literal("rejected") }),
      headers: NO_STORE,
    },
  ],
  errors: [...WRITE_ERRORS, error(403, "forbidden")],
});

export const workDeletionRoutes = [
  workTrashPost,
  workRestorePost,
  studentTrashGet,
  workDeletionRequestPost,
  studentDeletionRequestsGet,
  institutionDeletionRequestsGet,
  institutionDeletionRequestApprovePost,
  institutionDeletionRequestRejectPost,
] as const;
