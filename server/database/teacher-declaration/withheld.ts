// ARH-S8c: a bound declaration of an assignment that hides the names. The payload is built from an
// allow-list, so a field added to the declaration stays out until it is listed here and in the
// contract (teacher.declaration-fourth.get). The values are checked by the contract at the HTTP edge.
import type { Answer, Question } from "./index.ts";

export type WithheldDeclaration = {
  state: "withheld";
  payload: Record<string, unknown>;
  declarationSha256: null;
  ai: { hasUnbound: boolean };
  question: Question;
  questionAnswer: Answer;
};

type Fields = Record<string, unknown>;

/** Undefined when the stored payload does not have the parts of a declaration. */
export function withheldDeclaration(
  payload: unknown,
  unbound: unknown,
  question: Question,
  questionAnswer: Answer,
): WithheldDeclaration | undefined {
  if (!isFields(payload)) return undefined;
  const { form, ownWork, humanHelp, ai } = payload;
  if (!isFields(form) || !isFields(ownWork) || !isFields(humanHelp) || !isFields(ai)) {
    return undefined;
  }
  const entries = listOf(humanHelp.entries, ["kind", "text"]);
  const declaredTools = listOf(ai.declaredTools, ["toolLabel", "purposeText", "phaseText"]);
  // A file carries its format; a conversation carries only the reason.
  const attachments = listOf(ai.attachments, ["reason", "format"]);
  if (
    entries === undefined ||
    declaredTools === undefined ||
    attachments === undefined ||
    !Array.isArray(ai.recorded)
  ) {
    return undefined;
  }
  return {
    state: "withheld",
    payload: {
      ...pick(payload, ["declarationSchema", "assignmentId", "assignmentVersion", "revision"]),
      form: pick(form, ["formId", "formVersion", "formSha256"]),
      ownWork: pick(ownWork, ["confirmed"]),
      humanHelp: { received: humanHelp.received, entries },
      ai: { use: ai.use, declaredTools, hasRecorded: ai.recorded.length > 0, attachments },
    },
    declarationSha256: null,
    ai: { hasUnbound: Array.isArray(unbound) && unbound.length > 0 },
    question: question === null ? null : { questionId: question.questionId, text: question.text },
    questionAnswer:
      questionAnswer === null
        ? null
        : {
            questionId: questionAnswer.questionId,
            questionText: questionAnswer.questionText,
            text: questionAnswer.text,
          },
  };
}

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pick = (source: Fields, names: readonly string[]): Fields =>
  Object.fromEntries(
    names.filter((name) => source[name] !== undefined).map((name) => [name, source[name]]),
  );

function listOf(value: unknown, names: readonly string[]): Fields[] | undefined {
  if (!Array.isArray(value) || !value.every(isFields)) return undefined;
  return value.map((item) => pick(item, names));
}
