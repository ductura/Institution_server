import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// SRV-1101 (Ductus#2028, Val 11, C-12): the text checks of the editor and the
// Lekta profile of the institution of an accessible assignment. The identifiers
// are those of the editor prototype; this package imports nothing from the
// server, so the test in server/http/text-check-config keeps them equal to
// server/domain/settings/text-check-rules.ts. No work content is in the answer.
// SRV-V20-STIL-STUDENT (Val 20): citationStyle is the citation style of the same
// institution (the catalogue key citation.style, fpzg when none is set; a
// submitted work keeps the style it was submitted under, ARH-E5), so a
// student can format the bibliography without reading the institution level. It is
// optional in the schema only because a new required field would break clients
// (server/contracts/breaking.ts); the server always sends it.

// The closed list of the catalogue key citation.style; kept equal to
// server/domain/settings/catalogue.ts by the test in server/database/settings/text-check-config.test.ts.
export const CITATION_STYLES = [
  "fpzg",
  "apa",
  "chicago",
  "ieee",
  "vancouver",
  "harvard",
  "iso690",
  "fusnote",
] as const;

/** The version of our own printing a work is shown under (DAN-1684). */
export const PrintVersion = Type.Optional(
  Type.Union([Type.Integer({ minimum: 1 }), Type.Null()], {
    description:
      "The version of the printing of citations, notes, bibliography and page setup: for a submitted work the one the submission was made under, also after the printing is corrected; for a work in progress, withdrawn or returned the one a submission would record now. null: the submission has no known version. A client that does not know the version, or gets null, must not show the work under another one. Absent from an older server, which knows only version 1.",
  }),
);

/** R-189: the build of the application that took a submission. */
export const SubmissionApiVersion = Type.Optional(
  Type.Union([Type.String({ pattern: "^[0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6}$" }), Type.Null()], {
    description:
      "The version of the application (its published API) that took this submission, also after a later one. null: the submission is from before the record, its version is not known, or the names of the assignment are hidden from its teacher. Absent from an older server.",
  }),
);
export const SubmissionComponentsSha256 = Type.Optional(
  Type.Union([Type.String({ pattern: "^[0-9a-f]{64}$" }), Type.Null()], {
    description:
      "The SHA-256 of the list of components that version was built from (pnpm-lock.yaml of the server). null: as for apiVersion. Absent from an older server.",
  }),
);

export const studentTextCheckConfigGet = defineRoute({
  id: "student.text-check-config.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/text-check-config",
  inventory: "app/api/student/assignments/[assignmentId]/text-check-config/route.ts",
  access: "student_enrolled",
  summary:
    "The text checks the caller's institution turns on (enabledCheckIds, in the order of the prototype) and its Lekta profile (lektaProfileId, null when the institution has set none). The answer holds no content of any work. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "the configuration of the institution",
      body: closed({
        enabledCheckIds: Type.Array(Type.String({ minLength: 1, maxLength: 32 }), {
          maxItems: 32,
        }),
        // FAK-3-SRV; the summary stays as published (contracts:breaking holds it).
        lektaProfileId: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()], {
          description:
            "The Lekta profile the caller's work follows now: the student's choice for the work, the institution's setting or the faculty that runs the course; null when the work follows none.",
        }),
        citationStyle: Type.Optional(
          Type.Union(
            CITATION_STYLES.map((style) => Type.Literal(style)),
            {
              description:
                "The citation style of the caller's work on the assignment: the one its live submission was submitted under, otherwise the current one of the institution (catalogue key citation.style); fpzg when the institution has set none. Always sent.",
            },
          ),
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const textCheckConfigRoutes = [studentTextCheckConfigGet] as const;
