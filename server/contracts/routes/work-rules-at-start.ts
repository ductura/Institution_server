import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./versions.ts";

// R-155 (docs/contracts/work-rules-at-start-v1.md): the faculty rules and the
// evidence profile a work is read by. On a route of its own because the answers
// of the work and of its replay are read strictly by the clients.

export const workRulesAtStartGet = defineRoute({
  id: "work.rules-at-start.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/rules-at-start",
  inventory: "app/api/works/[documentId]/rules-at-start/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The rules in force when the assignment of a work was created, whatever changed since: the first version of the assignment. rulesVersion is the version of the faculty rules for its kind of work, the versionNo of student.faculty-rules.get, and null when the faculty had none then; it is not the rulesVersion of the configuration of the institution a work is opened with. evidenceProfile is the evidence profile of that first version. documentId is the reference the caller knows the work by. For the student whose work it is and its teacher or mentor. Everyone else, an unknown and a malformed work get one 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the rules at the start",
      body: closed({
        documentId: WorkId,
        rulesVersion: Type.Union([
          Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
          Type.Null(),
        ]),
        evidenceProfile: Type.Union([Type.Literal("basic"), Type.Literal("extended")]),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workRulesAtStartRoutes = [workRulesAtStartGet] as const;
