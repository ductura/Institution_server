import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { CITATION_STYLES } from "./text-check-config.ts";
import { workExportRulesGet } from "./work-export-rules.ts";

// ED-FAK-02 / FAK-4-SRV: the citation style of a work, found from the faculty the student signed in
// from; nobody confirms it by hand. The same answer for the student and the teacher (PRODUCT §5
// rule 5). It names no profile, no release and not who chose the style. Where no confirmed source
// names a style, the student of the work chooses one.
export const WorkCitationStyle = closed({
  /** The exact style of the faculty, for example "hr:efos"; null when only the family is known. */
  id: Type.Union([Type.String({ pattern: "^hr:[a-z0-9]+(?:-[a-z0-9]+)*$" }), Type.Null()]),
  /** The nearest of the styles we print; null when no style is known. */
  family: Type.Union([...CITATION_STYLES.map((style) => Type.Literal(style)), Type.Null()]),
  /** False: no confirmed source names this style, so it is shown only as not confirmed. */
  confirmed: Type.Boolean(),
});
export type WorkCitationStyle = Static<typeof WorkCitationStyle>;

export const workCitationStyleGet = defineRoute({
  id: "work.citation-style.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/citation-style",
  inventory: "app/api/works/[documentId]/citation-style/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The citation style of a work, for its readers, the same for the student and the teacher. It comes by itself, in this order: the template of the assignment, the setting of the institution, and the style known for the faculty whose rules the work follows. id is the exact style of the faculty (hr: and its name), or null when only the family is known; family is the nearest of the styles the exports print; confirmed is true when the template, the setting or a verified source of the faculty names the style. id and family may be present with confirmed false: the style may then be applied, and is shown as not confirmed. When all is null no style is known for the faculty, and the client must not assume one. A submitted work keeps the style of the moment it was submitted. Where nothing confirmed names a style, family is the one the student of the work chose with work.citation-style.put, with id null and confirmed false; the answer does not say whose it is. It gives no text and writes no access log. Another's, an unknown or a malformed work returns 404.",
  request: { params: workExportRulesGet.request.params },
  responses: [
    { status: 200, description: "the citation style of the work", body: WorkCitationStyle },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const WorkCitationStyleInput = closed({
  /** One of the styles we print; null takes the choice back. */
  style: Type.Union([...CITATION_STYLES.map((style) => Type.Literal(style)), Type.Null()]),
});
export type WorkCitationStyleInput = Static<typeof WorkCitationStyleInput>;

export const workCitationStylePut = defineRoute({
  id: "work.citation-style.put",
  method: "PUT",
  path: "/api/v1/works/{documentId}/citation-style",
  inventory: "app/api/works/[documentId]/citation-style/route.ts",
  access: "student_owner",
  summary:
    "Stores the citation style the student chooses for the own work, or takes the choice back with null, and answers the style the work has then, as work.citation-style.get does for the student and the teacher and as the exports take it. A choice is possible only while the style of the work is not confirmed; when the template of the assignment, the setting of the institution or a verified source of the faculty names a style, and while the work is submitted, it is 409 and nothing is stored. A style that is confirmed later comes before the choice, and a submitted work keeps the choice of the moment it was submitted. Anybody but the student who holds the work, an unknown and a malformed work are the same 404 (C-23).",
  request: {
    params: workExportRulesGet.request.params,
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: WorkCitationStyleInput,
  },
  responses: [
    { status: 200, description: "the citation style the work has now", body: WorkCitationStyle },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const workCitationStyleRoutes = [workCitationStyleGet, workCitationStylePut] as const;
