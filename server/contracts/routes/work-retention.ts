import { Type } from "@sinclair/typebox";
import { closed, defineRoute, error } from "../schema/index.ts";
import { WorkId } from "./versions.ts";

// Ductus#2084 §7.3-7.7. A named list is a reference, never proof of approval.
const source = {
  state: Type.Literal("bound"),
  listName: Type.String({ minLength: 1, maxLength: 200 }),
  listMark: Type.Union([Type.String({ minLength: 1, maxLength: 50 }), Type.Null()]),
};

export const workRetentionGet = defineRoute({
  id: "work.retention.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/retention",
  inventory: "app/api/works/[documentId]/retention/route.ts",
  access: "signed_in",
  summary:
    "The retention rule bound at the last submission click. A withdrawal leaves no submission, a return for revision keeps the rule until the next click. No later setting fills a missing rule. The student entitled to the submission, a teacher or mentor of the work and an administrator of its institution read the same rule. No identity, content or expiry date is returned. Nothing is deleted under this rule. An unknown, malformed or inaccessible work gives the same 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "no submission, no rule at submission, or the rule from the cited list",
      body: closed({
        deletionByRule: Type.Literal(false),
        retention: Type.Union([
          closed({ state: Type.Literal("not_submitted") }),
          closed({ state: Type.Literal("not_set") }),
          closed({
            ...source,
            kind: Type.Literal("years"),
            years: Type.Integer({ minimum: 1, maximum: 100 }),
            starts: Type.Union([
              Type.Literal("created"),
              Type.Literal("closed"),
              Type.Literal("not_stated"),
            ]),
          }),
          closed({
            ...source,
            kind: Type.Union([
              Type.Literal("permanent"),
              Type.Literal("until_graduation"),
              Type.Literal("until_academic_year_end"),
            ]),
          }),
        ]),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workRetentionRoutes = [workRetentionGet] as const;
