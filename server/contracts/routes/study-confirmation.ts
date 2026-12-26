// IDN-1-SRV (ductura/.github, PLAN-PRIJAVA-ISVU; owner decision of 26. 12. 2026.): the institution
// confirms a student's level, year and length of study while neither AAI nor ISVU gives them. What
// AAI or ISVU sends applies at once and by itself; a confirmation never replaces it. The rule of who
// may ask for a mentor does not change (docs/contracts/mentorship-eligibility-v1.md). Who may is the
// SECURITY DEFINER RPCs' (app.confirm_study_status, app.institution_study_status); the caller and the
// institution come only from the session, the person only from the path.
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { END, Name } from "./teacher.ts";

const LowerUuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});

const StudyLevel = Type.Union([
  Type.Literal("undergraduate"),
  Type.Literal("graduate"),
  Type.Literal("integrated"),
]);
/** A year of study, or the length of a programme in years. */
const StudyYears = Type.Integer({ minimum: 1, maximum: 8 });

const PATH = "/api/v1/institution/admin/people/{userId}/study-status";
const INVENTORY = "app/api/institution/admin/people/[userId]/study-status/route.ts";
const PARAMS = closed({ userId: Type.String({ minLength: 1 }) });
const SAME_404 =
  "A person of another institution, a missing one and one who did not sign in as a student are the same 404.";

export const studyStatusGet = defineRoute({
  id: "institution.study-status.get",
  method: "GET",
  path: PATH,
  inventory: INVENTORY,
  access: "institution_admin",
  summary: `The study status of the student in the path, for a confirmed administrator of the student's institution: the level, the year and the length of the study, which source gave them (aai, isvu or institution) and when. confirmedBy is the administrator whose confirmation it is, with a null name when the account has none released, and null for a status from AAI or ISVU. status is null while no source has given one. The read is recorded as log_read on the institution. ${SAME_404} A caller who is not a confirmed administrator is 403; a malformed id is 422.`,
  request: { params: PARAMS },
  responses: [
    {
      status: 200,
      description: "the study status, or null",
      body: closed({
        status: Type.Union([
          closed({
            source: Type.Union([
              Type.Literal("aai"),
              Type.Literal("isvu"),
              Type.Literal("institution"),
            ]),
            studyLevel: StudyLevel,
            yearOfStudy: StudyYears,
            programYears: StudyYears,
            recordedAt: Instant,
            confirmedBy: Type.Union([
              closed({
                personId: LowerUuid,
                name: Type.Union([closed({ givenName: Name, familyName: Name }), Type.Null()]),
              }),
              Type.Null(),
            ]),
          }),
          Type.Null(),
        ]),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const studyStatusPost = defineRoute({
  id: "institution.study-status.post",
  method: "POST",
  path: PATH,
  inventory: INVENTORY,
  access: "institution_admin",
  summary: `A confirmed administrator of the institution confirms the level, the year and the length of study of the student in the path. Only while neither AAI nor ISVU has given them: over a status of theirs a confirmation is 409, and what they send later replaces it at once. A new confirmation replaces an earlier one. changed is false when the same values were already confirmed, and nothing is written; every change is kept with who confirmed it and when. ${SAME_404} A caller who is not a confirmed administrator, and an administrator naming themself, is 403. A year past the length of the study, a value outside its range and a malformed id are 422.`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    params: PARAMS,
    body: closed({
      studyLevel: StudyLevel,
      yearOfStudy: StudyYears,
      programYears: StudyYears,
    }),
  },
  responses: [
    {
      status: 200,
      description: "whether the confirmed values changed",
      body: closed({ changed: Type.Boolean() }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
  ],
});

export const studyConfirmationRoutes = [studyStatusGet, studyStatusPost] as const;
