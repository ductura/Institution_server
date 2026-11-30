import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./collaboration.ts";

// A1-AUTOTIPKAC-ZASTAVICA (owner's decision C14, 30. 11. 2026.): the autotyper
// flag of a work. A fixed, deterministic rule over the recorded rhythm of
// typing (only gaps in milliseconds, no key, no content) marks a work "for
// review" by its teacher. It is a signal for a person to look, never a penalty
// or a verdict on authorship: it blocks nothing and enters no grade or export.
// No model, nothing learned (rule 13). Off for every institution unless its
// config/faculties/<faculty>/autotyper-flag.json switches it on (owner's PR);
// the teacher's switch of the rhythm also holds (no rhythm, nothing to judge).
// The student who owns the work reads the same answer as its teacher.

const Count = Type.Integer({ minimum: 0, maximum: 100_000 });

export const autotyperFlagGet = defineRoute({
  id: "work.autotyper-flag.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/autotyper-flag",
  inventory: "app/api/works/[documentId]/autotyper-flag/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The autotyper flag of a work: whether a fixed rule over its recorded rhythm of typing (bursts of at least 30 gaps that are almost equal or mostly repeat one gap; two such bursts mark the work) asks the teacher to look at it. A signal for review, not a verdict on authorship: it blocks nothing and enters no grade. enabled is false while the institution's setting is off (the default); then nothing is judged. The same answer for the student who owns the work and for its readers. Another's, an unknown or a malformed work returns 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the flag, or enabled false while the setting is off",
      body: closed({
        enabled: Type.Boolean(),
        rule: Type.Literal("rhythm-uniformity-v1"),
        forReview: Type.Boolean(),
        burstsChecked: Count,
        machineLikeBursts: Count,
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const autotyperFlagRoutes = [autotyperFlagGet] as const;
