import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";
import { CITATION_STYLES } from "./text-check-config.ts";
import { workExportRulesGet } from "./work-export-rules.ts";

// ED-FAK-02 / FAK-4-SRV: the citation style of a work, found from the faculty the student signed in
// from; nobody confirms it by hand. The same answer for the student and the teacher (PRODUCT §5
// rule 5). It names no profile, no release and not who chose the style.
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
    "The citation style of a work, for its readers, the same for the student and the teacher. It comes by itself, in this order: the template of the assignment, the setting of the institution, and the style known for the faculty whose rules the work follows. id is the exact style of the faculty (hr: and its name), or null when only the family is known; family is the nearest of the styles the exports print; confirmed is true when the template, the setting or a verified source of the faculty names the style. id and family may be present with confirmed false: the style may then be applied, and is shown as not confirmed. When all is null no style is known for the faculty, and the client must not assume one. A submitted work keeps the style of the moment it was submitted. It gives no text and writes no access log. There is no route to set it. Another's, an unknown or a malformed work returns 404.",
  request: { params: workExportRulesGet.request.params },
  responses: [
    { status: 200, description: "the citation style of the work", body: WorkCitationStyle },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workCitationStyleRoutes = [workCitationStyleGet] as const;
