import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { Instant, SourceId } from "./student-sources.ts";
import { WorkId } from "./versions.ts";

// R-8 (docs/contracts/source-checks-v1.md): the recorded checks of the sources of
// a work. The two older checks (student.work-sources.check.post and
// student.work-sources.existence.post) still store nothing; this pair records
// what the catalogue answered and when, so the work can show it later.

const SourceCheck = closed({
  sourceId: SourceId,
  checkedAt: Instant,
  outcome: Type.Union([
    Type.Literal("found"),
    Type.Literal("weak"),
    Type.Literal("not_found"),
    Type.Literal("not_indexed"),
    Type.Literal("unavailable"),
  ]),
  retraction: Type.Union([
    Type.Literal("retracted"),
    Type.Literal("partial"),
    Type.Literal("concern"),
    Type.Null(),
  ]),
});

const READ_ERRORS = [
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;

export const workSourceCheckPost = defineRoute({
  id: "work.source-checks.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/sources/{sourceId}/checks",
  inventory: "app/api/works/[documentId]/sources/[sourceId]/checks/route.ts",
  access: "student_enrolled",
  summary:
    "Checks one source of the caller's own work in the public catalogues (Crossref, OpenAlex) and records the outcome with its time. The request has no body: the server reads the stored source and decides the outcome. Only the DOI, title, authors, year and container of the source leave the server, never the text or the id of the work or its student. unavailable is recorded when the catalogue does not answer in time. A web source without a DOI cannot be checked, and a source holds up to 50 checks and a work up to 2000; each answers 422 before anything is asked. A caller outside the local development gate answers 403 or 503, a call too soon 429 with Retry-After, and none of them records anything.",
  request: { params: closed({ documentId: WorkId, sourceId: SourceId }) },
  responses: [{ status: 201, description: "the recorded check", body: SourceCheck }],
  errors: [...MUTATION_GUARD, ...READ_ERRORS, error(403, "forbidden"), error(422, "invalid_input")],
});

export const workSourceChecksGet = defineRoute({
  id: "work.source-checks.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/source-checks",
  inventory: "app/api/works/[documentId]/source-checks/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Every recorded check of the sources of a work, oldest first, for its student, the teacher of the assignment and the mentor. A source that was never checked has none, which says only that no check is recorded. Checks of a source the student removed stay, under its id. The outcome is what the catalogue answered at checkedAt, not a judgement of the source.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the recorded checks",
      body: closed({ documentId: WorkId, checks: Type.Array(SourceCheck, { maxItems: 2000 }) }),
    },
  ],
  errors: READ_ERRORS,
});

export const sourceCheckRoutes = [workSourceCheckPost, workSourceChecksGet] as const;
