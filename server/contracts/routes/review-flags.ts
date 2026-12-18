import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./collaboration.ts";

// IDE-F3-SRV-ZASTAVICE-PRAGOVI (Daniel 17. 12. 2026., Ductus#2074
// c.7807481355; contract proposed by the Lab, c.7817683731): the review flags
// of a work against the thresholds of its institution, with the class average
// for comparison. Only facts already recorded about how the work came to be:
// the share pasted from an unknown source, how fast the input came (the
// recorded rhythm, gaps only) and how few changes the text was written in. A
// flag is a signal for the teacher to look, never a verdict on authorship and
// never a percentage of "AI": no model, nothing learned, it blocks nothing and
// enters no grade or export. The class average is hidden on the server below
// five students (as course.aggregate.get, SRV-1704). For the teacher of the
// work: the student who owns it reads 404, as another's work (open for the
// owner: whether the student sees it). fast_writing is computed and answered;
// whether a client shows it waits for the owner's decision NF5-Q4.

const State = Type.Union([
  Type.Literal("in_line"),
  Type.Literal("for_review"),
  Type.Literal("threshold_not_set"),
  Type.Literal("off"),
]);
/** One flag; max bounds its measure, threshold and class average (100 for a percent). */
const flag = <Kind extends string, Unit extends string>(kind: Kind, unit: Unit, max: number) => {
  const Measure = Type.Union([Type.Number({ minimum: 0, maximum: max }), Type.Null()]);
  return closed({
    kind: Type.Literal(kind),
    measured: Measure,
    unit: Type.Literal(unit),
    threshold: Measure,
    state: State,
    classComparison: Type.Union([
      closed({ status: Type.Literal("suppressed") }),
      closed({
        status: Type.Literal("available"),
        average: Type.Number({ minimum: 0, maximum: max }),
        students: Type.Integer({ minimum: 5, maximum: 100_000 }),
      }),
    ]),
  });
};

export const reviewFlagsGet = defineRoute({
  id: "work.review-flags.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/review-flags",
  inventory: "app/api/works/[documentId]/review-flags/route.ts",
  access: "course_teacher",
  summary:
    "The review flags of a work for its teacher, always three in this order: pasted (the share of text pasted from an unknown source, percent; the threshold is the faculty's threshold of pasted_unknown), fast_writing (inputs per minute from the median gap of the recorded rhythm) and few_revisions (how many changes the text was recorded in). state is off while nothing is measured (no text recorded, the rhythm switched off or empty), threshold_not_set while the institution has no threshold (there are no defaults), otherwise in_line or for_review: above the threshold for pasted and fast_writing, below it for few_revisions; a measure equal to the threshold is in_line. Each flag has classComparison, the average of the same measure over the students of the assignment the caller may read, available only with at least five students who have the measure, otherwise suppressed. A signal for review, never a verdict on authorship: no model, it blocks nothing and enters no grade. The student who owns the work, another's, an unknown or a malformed work returns 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the three flags",
      body: closed({
        rule: Type.Literal("review-flags-v1"),
        flags: Type.Array(
          Type.Union([
            flag("pasted", "percent", 100),
            flag("fast_writing", "inputs_per_minute", 60_000),
            flag("few_revisions", "changes", Number.MAX_SAFE_INTEGER),
          ]),
          { minItems: 3, maxItems: 3 },
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const reviewFlagsRoutes = [reviewFlagsGet] as const;
