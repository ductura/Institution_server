import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./versions.ts";

// R-203: whether the record of a work is whole. On a route of its own because
// the answers that show the record are read strictly by the clients.

const Minute = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:00\\.000Z$" });

export const workRecordStateGet = defineRoute({
  id: "work.record-state.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/record-state",
  inventory: "app/api/works/[documentId]/record-state/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Whether the record of a work could be confirmed. not_submitted: no submission that is not withdrawn. checking: the work is submitted and the check of its record has not ended; the submission and its time already hold. complete: the record is whole up to the submission. incomplete: a part of the record is not confirmed, and affected says from when to when, to the minute. unreadable: the record cannot be read, so nothing of it is shown; the text of the work does not come from it and is not touched. The state says nothing about the cause or about the student and never stops writing or submitting. The student of the work and its reader get the same answer; everyone else, an unknown and a malformed work get one 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the state of the record",
      headers: ["cache-control"],
      body: closed({
        state: Type.Union([
          Type.Literal("not_submitted"),
          Type.Literal("checking"),
          Type.Literal("complete"),
          Type.Literal("incomplete"),
          Type.Literal("unreadable"),
        ]),
        affected: Type.Union([closed({ from: Minute, to: Minute }), Type.Null()]),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workRecordStateRoutes = [workRecordStateGet] as const;
