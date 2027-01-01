// OC-83 (rule 5, D-135): the files of the record of one published grade, for the student it was
// given to. Pure: what the student may already read of the own work goes in (the published grades
// with their points, the published justification with the rubric version it used, the published
// comments, the declaration bound to the submission and the submitted text); out come readable
// text and JSON files in a fixed order, so the same data gives the same bytes. manifest.json is
// the table of contents: it names every other file with its size and SHA-256 and is not signed;
// the signed receipt of the submission is in the portable record (SRV-1312). Nothing here
// computes a number or reads a level as a grade, and no name of a person goes in.
import { canonicalizeJcs } from "../forensics/index.ts";

import {
  checkListedFiles,
  fillTemplate as fill,
  listFiles,
  parseFileManifest,
  sha256Hex,
  type FileListProblem,
  type ManifestFile,
} from "./package-files.ts";

export const GRADE_RECORD_FORMAT = "ductura.grade-record.v1" as const;
export const GRADE_RECORD_FILENAME = "zapis-ocjene.zip" as const;
export const GRADE_RECORD_FILES = {
  manifest: "manifest.json",
  readable: "zapis-ocjene.txt",
  grade: "ocjena.json",
  rubric: "rubrika.json",
  comments: "komentari.json",
  declaration: "izjava.json",
  text: "rad.json",
  notice: "procitaj-me.txt",
} as const;

type Points = { readonly value: number; readonly max: number };
type GradeValue = "1" | "2" | "3" | "4" | "5" | "pass" | "fail";

export type GradeRecordGrade = {
  readonly id: string;
  readonly grade: GradeValue;
  readonly previousGrade: GradeValue | null;
  readonly reason: string | null;
  readonly justificationId: string;
  /** ISO 8601, UTC. */
  readonly publishedAt: string;
  readonly points: Points | null;
  readonly previousPoints: Points | null;
  /** The rubric version the grade was given by; 0 is the built-in criteria, null not recorded. */
  readonly rubricVersion: number | null;
  readonly justificationRubricVersion: number;
};

export type GradeRecordCriterion = {
  readonly id: string;
  readonly title: string;
  readonly levels: readonly { readonly label: string; readonly descriptor: string }[];
};

export type GradeRecordComment = {
  readonly threadId: string;
  readonly position: number;
  readonly authorRole: "teacher" | "student";
  /** Null for a deleted comment. */
  readonly body: string | null;
  /** Five-minute windows, as the student reads them everywhere. */
  readonly createdAt: string;
  readonly deletedAt: string | null;
  readonly state: "open" | "answered" | "resolved";
  readonly confirmed: boolean;
  readonly revision: number | null;
  readonly kind: "must" | "sugg" | "q" | "praise" | null;
  readonly anchor: Readonly<Record<string, unknown>> | null;
  readonly also: unknown;
  readonly place: unknown;
  readonly suggestion: { readonly text: string; readonly state: string } | null;
};

/** The declaration bound to the submission, as the student confirmed it. */
export type GradeRecordDeclaration = {
  readonly formText: string;
  readonly payload: Readonly<Record<string, unknown>> & {
    readonly confirmedAt: string;
    readonly humanHelp: { readonly entries: readonly { readonly text: string }[] };
    readonly ai: {
      readonly use: string;
      readonly declaredTools: readonly { readonly toolLabel: string }[];
    };
  };
  readonly sha256: string;
  readonly questionAnswer: { readonly questionText: string; readonly text: string } | null;
  readonly mismatchExplanation: string | null;
  readonly reflection: string | null;
};

export type GradeRecordInput = {
  readonly documentId: string;
  readonly work: {
    readonly courseName: string;
    /** As `2026/2027`. */
    readonly academicYear: string;
    readonly assignmentTitle: string;
    readonly workKind: "text" | "slides" | "spreadsheet";
  };
  /** The published grades, oldest first; the last one is in force. */
  readonly grades: readonly GradeRecordGrade[];
  /** The latest published justification; it can be newer than the one the grade names. */
  readonly justification: {
    readonly id: string;
    readonly rubricVersion: number;
    /** Null exactly for version 0, the built-in criteria. */
    readonly criteria: readonly GradeRecordCriterion[] | null;
    readonly selectedLevels: readonly { readonly criterionId: string; readonly level: 0 | 1 | 2 }[];
    readonly feedback: string | null;
    readonly publishedAt: string;
  };
  /** The submission that holds now; null when there is none. */
  readonly submission: {
    readonly revision: number;
    readonly requestedAt: string;
    /** The exact submitted text. */
    readonly text: string;
    /** Null while the receipt is not signed. */
    readonly receipt: {
      readonly submissionId: string;
      readonly signedAt: string;
      readonly artifactSha256: string;
      readonly digestSha256: string;
    } | null;
  } | null;
  readonly comments: readonly GradeRecordComment[];
  readonly declaration: GradeRecordDeclaration | null;
};

/** The words of the record, from the catalogue (locales, `evidenceExport.gradeRecord`). */
export type GradeRecordLabels = {
  readonly notice: Readonly<
    Record<"contents" | "notIncluded" | "official" | "integrity" | "check", string>
  >;
  readonly grades: Readonly<Record<GradeValue, string>>;
  readonly criteria: Readonly<Record<string, string>>;
  readonly levels: Readonly<Record<"low" | "mid" | "high", string>>;
  readonly kinds: Readonly<Record<"must" | "sugg" | "q" | "praise", string>>;
  readonly roles: Readonly<Record<"teacher" | "student", string>>;
  readonly states: Readonly<Record<"open" | "answered" | "resolved", string>>;
  readonly lines: Readonly<
    Record<
      | "title"
      | "course"
      | "gradeHeading"
      | "grade"
      | "points"
      | "published"
      | "reason"
      | "earlierHeading"
      | "earlier"
      | "unofficial"
      | "submissionHeading"
      | "submission"
      | "receiptPending"
      | "noSubmission"
      | "submittedLater"
      | "rubricHeading"
      | "builtInRubricHeading"
      | "otherRubric"
      | "criterion"
      | "notMarked"
      | "feedbackHeading"
      | "noFeedback"
      | "otherJustification"
      | "commentsHeading"
      | "noComments"
      | "comment"
      | "deleted"
      | "quote"
      | "suggestion"
      | "declarationHeading"
      | "noDeclaration"
      | "confirmed"
      | "aiUsed"
      | "aiNotUsed"
      | "tool"
      | "help"
      | "question"
      | "answer"
      | "explanation"
      | "reflection",
      string
    >
  >;
};

export type GradeRecordFile = { readonly name: string; readonly data: Uint8Array };
export type GradeRecordManifest = {
  format: typeof GRADE_RECORD_FORMAT;
  documentId: string;
  gradeId: string;
  rubricVersion: number;
  files: ManifestFile[];
};
export type GradeRecordBuild =
  | { readonly status: "built"; readonly files: readonly GradeRecordFile[] }
  | { readonly status: "refused"; readonly reason: "no_grade" | "text_mismatch" };

const encoder = new TextEncoder();
/** `2026-12-26 10:33 UTC` of an ISO 8601 instant. */
const minuteOf = (instant: string) =>
  `${new Date(instant).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const isAfter = (a: string, b: string) => Date.parse(a) > Date.parse(b);
const LEVEL_KEYS = ["low", "mid", "high"] as const;

/** The criteria of the justification; the built-in ones carry the catalogue's words. */
function criteriaOf(
  { criteria }: GradeRecordInput["justification"],
  labels: GradeRecordLabels,
): readonly GradeRecordCriterion[] {
  if (criteria !== null) return criteria;
  const levels = LEVEL_KEYS.map((key) => ({ label: labels.levels[key], descriptor: "" }));
  return Object.entries(labels.criteria).map(([id, title]) => ({ id, title, levels }));
}

/** zapis-ocjene.txt: everything of the record a person reads without any program. */
function readableOf(
  input: GradeRecordInput,
  current: GradeRecordGrade,
  sha256: string | null,
  labels: GradeRecordLabels,
): string {
  const { work, justification, submission, comments, declaration } = input;
  const { lines: t } = labels;
  const gradeWords = (entry: GradeRecordGrade) =>
    entry.points === null
      ? labels.grades[entry.grade]
      : `${labels.grades[entry.grade]} · ${fill(t.points, {
          value: String(entry.points.value).replace(".", ","),
          max: String(entry.points.max).replace(".", ","),
        })}`;
  const earlier = input.grades.slice(0, -1);
  const marks = new Map(justification.selectedLevels.map((m) => [m.criterionId, m.level]));
  const block = (heading: string, lines: readonly string[]) => [heading, ...lines].join("\n");
  const grade = [
    fill(t.grade, { grade: gradeWords(current) }),
    fill(t.published, { at: minuteOf(current.publishedAt) }),
    ...(current.reason === null ? [] : [fill(t.reason, { reason: current.reason })]),
    t.unofficial,
  ];
  const submitted =
    submission === null
      ? [t.noSubmission]
      : [
          fill(t.submission, {
            revision: String(submission.revision),
            at: minuteOf(submission.requestedAt),
            sha256: sha256 ?? "",
          }),
          ...(submission.receipt === null ? [t.receiptPending] : []),
          ...(isAfter(submission.requestedAt, current.publishedAt) ? [t.submittedLater] : []),
        ];
  const rubric = [
    ...criteriaOf(justification, labels).map(({ id, title, levels }) => {
      const level = marks.get(id);
      const chosen = level === undefined ? undefined : levels[level];
      const words = chosen === undefined ? t.notMarked : chosen.label;
      return fill(t.criterion, {
        title,
        level: chosen?.descriptor ? `${words} (${chosen.descriptor})` : words,
      });
    }),
    ...(current.rubricVersion !== null && current.rubricVersion !== justification.rubricVersion
      ? [fill(t.otherRubric, { version: String(current.rubricVersion) })]
      : []),
  ];
  const feedback = [
    justification.feedback ?? t.noFeedback,
    ...(justification.id === current.justificationId ? [] : [t.otherJustification]),
  ];
  const commentLines = comments.flatMap((comment) => {
    const words = comment.body ?? t.deleted;
    const quote = comment.anchor?.quote;
    return [
      fill(t.comment, {
        who: labels.roles[comment.authorRole],
        at: minuteOf(comment.createdAt),
        state: labels.states[comment.state],
        body: comment.kind === null ? words : `[${labels.kinds[comment.kind]}] ${words}`,
      }),
      ...(typeof quote === "string" && quote !== "" ? [fill(t.quote, { quote })] : []),
      ...(comment.suggestion === null
        ? []
        : [fill(t.suggestion, { text: comment.suggestion.text })]),
    ];
  });
  const declared =
    declaration === null
      ? [t.noDeclaration]
      : [
          declaration.formText,
          fill(t.confirmed, { at: minuteOf(declaration.payload.confirmedAt) }),
          declaration.payload.ai.use === "used" ? t.aiUsed : t.aiNotUsed,
          ...declaration.payload.ai.declaredTools.map((x) => fill(t.tool, { tool: x.toolLabel })),
          ...declaration.payload.humanHelp.entries.map((x) => fill(t.help, { text: x.text })),
          ...(declaration.questionAnswer === null
            ? []
            : [
                fill(t.question, { text: declaration.questionAnswer.questionText }),
                fill(t.answer, { text: declaration.questionAnswer.text }),
              ]),
          ...(declaration.mismatchExplanation === null
            ? []
            : [fill(t.explanation, { text: declaration.mismatchExplanation })]),
          ...(declaration.reflection === null
            ? []
            : [fill(t.reflection, { text: declaration.reflection })]),
        ];
  return [
    block(fill(t.title, { title: work.assignmentTitle }), [
      fill(t.course, { course: work.courseName, year: work.academicYear }),
    ]),
    block(t.gradeHeading, grade),
    ...(earlier.length === 0
      ? []
      : [
          block(
            t.earlierHeading,
            earlier.map((entry) =>
              fill(t.earlier, { at: minuteOf(entry.publishedAt), grade: gradeWords(entry) }),
            ),
          ),
        ]),
    block(t.submissionHeading, submitted),
    block(
      justification.criteria === null
        ? t.builtInRubricHeading
        : fill(t.rubricHeading, { version: String(justification.rubricVersion) }),
      rubric,
    ),
    block(t.feedbackHeading, feedback),
    block(t.commentsHeading, comments.length === 0 ? [t.noComments] : commentLines),
    block(t.declarationHeading, declared),
  ].join("\n\n");
}

/**
 * The files of the record, manifest first. `no_grade` before the first publication;
 * `text_mismatch` when the submitted text is not the one the receipt was signed for.
 */
export function buildGradeRecordFiles(
  input: GradeRecordInput,
  labels: GradeRecordLabels,
): GradeRecordBuild {
  const current = input.grades.at(-1);
  if (current === undefined) return { status: "refused", reason: "no_grade" };
  const { submission, justification } = input;
  const text = submission === null ? null : encoder.encode(submission.text);
  const sha256 = text === null ? null : sha256Hex(text);
  const receipt = submission?.receipt ?? null;
  if (receipt !== null && receipt.artifactSha256 !== sha256) {
    return { status: "refused", reason: "text_mismatch" };
  }
  const json = (name: string, value: unknown): GradeRecordFile => ({
    name,
    data: encoder.encode(canonicalizeJcs(value)),
  });
  const words = (name: string, value: string): GradeRecordFile => ({
    name,
    data: encoder.encode(`${value}\n`),
  });
  const { contents, notIncluded, official, integrity, check } = labels.notice;
  const others: GradeRecordFile[] = [
    words(GRADE_RECORD_FILES.readable, readableOf(input, current, sha256, labels)),
    json(GRADE_RECORD_FILES.grade, {
      official: false,
      documentId: input.documentId,
      work: input.work,
      grade: current,
      history: input.grades,
      submission:
        submission === null
          ? null
          : {
              revision: submission.revision,
              requestedAt: submission.requestedAt,
              artifactSha256: sha256,
              submittedAfterGrade: isAfter(submission.requestedAt, current.publishedAt),
              receipt,
            },
    }),
    json(GRADE_RECORD_FILES.rubric, {
      justificationId: justification.id,
      justifiesGrade: justification.id === current.justificationId,
      publishedAt: justification.publishedAt,
      rubricVersion: justification.rubricVersion,
      builtIn: justification.criteria === null,
      criteria: criteriaOf(justification, labels),
      selectedLevels: justification.selectedLevels,
      feedback: justification.feedback,
    }),
    json(GRADE_RECORD_FILES.comments, { comments: input.comments }),
    json(GRADE_RECORD_FILES.declaration, { declaration: input.declaration }),
    ...(text === null ? [] : [{ name: GRADE_RECORD_FILES.text, data: text }]),
    words(
      GRADE_RECORD_FILES.notice,
      [contents, notIncluded, official, integrity, check].join("\n\n"),
    ),
  ];
  const manifest: GradeRecordManifest = {
    format: GRADE_RECORD_FORMAT,
    documentId: input.documentId,
    gradeId: current.id,
    rubricVersion: justification.rubricVersion,
    files: listFiles(others),
  };
  return { status: "built", files: [json(GRADE_RECORD_FILES.manifest, manifest), ...others] };
}

/** The offline check of the unpacked record (name to bytes): null when it holds. */
export function verifyGradeRecord(
  files: ReadonlyMap<string, Uint8Array>,
): "manifest_missing" | "manifest_malformed" | FileListProblem | null {
  const bytes = files.get(GRADE_RECORD_FILES.manifest);
  if (bytes === undefined) return "manifest_missing";
  const manifest = parseFileManifest(bytes, GRADE_RECORD_FORMAT);
  if (manifest === null) return "manifest_malformed";
  return checkListedFiles(GRADE_RECORD_FILES.manifest, manifest.files, files);
}
