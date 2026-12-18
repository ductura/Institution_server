// The kinds of question the rules can suggest, in their order of precedence: when
// one sentence triggers several, the first kind in this list wins.

export const QUESTION_KINDS = [
  "unsourcedResearch",
  "unsourcedNumber",
  "absoluteClaim",
  "conclusionStep",
  "undefinedTerm",
  "newInConclusion",
  "thinSection",
] as const;

export type QuestionKind = (typeof QUESTION_KINDS)[number];

/** Where a question stands: a block of the work and a range of its text in code points, `end` exclusive (as origin_segment). */
export type QuestionAnchor = { block: number; start: number; end: number };

/** The values a question's text is filled with; only what its kind uses is present. */
export type QuestionParams = { quote?: string; term?: string; heading?: string };

/**
 * One suggested question. The text is never here (docs/CODE_STYLE.md §8): `messageKey`
 * names the template in locales/teacher-questions.ts and `params` fill it.
 */
export type QuestionCandidate = {
  kind: QuestionKind;
  messageKey: `teacherQuestions.${QuestionKind}`;
  params: QuestionParams;
  anchor: QuestionAnchor;
};
