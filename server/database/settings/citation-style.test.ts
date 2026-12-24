import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { WithActor } from "../index.ts";

import {
  readAssignmentCitationStyle,
  readAssignmentSubmissionCitationStyles,
  readAssignmentSubmittedCitationStyle,
  readWorkCitationStyle,
  readWorkSubmissionCitationStyles,
  readWorkSubmittedCitationStyle,
} from "./citation-style.ts";

// ARH-E5: the outcomes of the four reads; which style holds is decided by the
// database (448-citation-style.sql).
const ID = "00000000-0000-4000-8000-0000000000a1";
const actor = (answer: () => object[]) => {
  const calls: [string, readonly unknown[] | undefined][] = [];
  const withActor: WithActor = (_token, run) =>
    run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        calls.push([sql, values]);
        const rows = answer();
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  return { withActor: withRefs(withActor), calls };
};
const refuse = (code: string) => () => {
  throw Object.assign(new Error("refused"), { code });
};

describe.each([
  ["readAssignmentCitationStyle", readAssignmentCitationStyle, "app.my_citation_style("],
  [
    "readAssignmentSubmittedCitationStyle",
    readAssignmentSubmittedCitationStyle,
    "app.my_submitted_citation_style(",
  ],
  ["readWorkCitationStyle", readWorkCitationStyle, "app.work_citation_style("],
  [
    "readWorkSubmittedCitationStyle",
    readWorkSubmittedCitationStyle,
    "app.work_submitted_citation_style(",
  ],
])("%s", (_name, read, call) => {
  it("asks the one resolver for the id and gives its answer", async () => {
    const { withActor, calls } = actor(() => [{ style: "apa" }]);
    expect(await read(withActor, "t", ID)).toEqual({ status: "ok", citationStyle: "apa" });
    expect(calls).toEqual([[expect.stringContaining(call), [ID]]]);
  });

  it("tells a missing session from a refused relation, and throws the rest", async () => {
    const outcome = (code: string) => read(actor(refuse(code)).withActor, "t", ID);
    expect(await outcome("ZD401")).toEqual({ status: "unauthenticated" });
    expect(await outcome("ZD403")).toEqual({ status: "not_found" });
    await expect(outcome("XX000")).rejects.toThrow("refused");
  });

  it("throws on an answer without a style, never a guess", async () => {
    for (const rows of [[], [{ style: 7 }]]) {
      await expect(read(actor(() => rows).withActor, "t", ID)).rejects.toThrow("gave no style");
    }
  });
});

it("reads a null style as no such work for the teacher, and as a fault for the student", async () => {
  const { withActor } = actor(() => [{ style: null }]);
  for (const read of [readWorkCitationStyle, readWorkSubmittedCitationStyle]) {
    expect(await read(withActor, "t", ID)).toEqual({ status: "not_found" });
  }
  await expect(readAssignmentCitationStyle(withActor, "t", ID)).rejects.toThrow(
    "app.my_citation_style gave no style",
  );
  await expect(readAssignmentSubmittedCitationStyle(withActor, "t", ID)).rejects.toThrow(
    "app.my_submitted_citation_style gave no style",
  );
});

// D-332: the style of every submission, not only of the live one.
const RETURNED = "00000000-0000-4000-8000-0000000000b1";
const LATER = "00000000-0000-4000-8000-0000000000b2";
const submitted = (submissionId: unknown, style: unknown) => ({
  assignmentId: ID,
  submissionId,
  style,
});

describe.each([
  [
    "readAssignmentSubmissionCitationStyles",
    readAssignmentSubmissionCitationStyles,
    "app.my_submission_citation_styles(",
  ],
  [
    "readWorkSubmissionCitationStyles",
    readWorkSubmissionCitationStyles,
    "app.work_submission_citation_styles(",
  ],
])("%s", (_name, read, call) => {
  it("gives every submission its own style, in the order of the database", async () => {
    const { withActor, calls } = actor(() => [
      submitted(RETURNED, "apa"),
      submitted(LATER, "ieee"),
    ]);
    expect(await read(withActor, "t", ID)).toEqual({
      status: "ok",
      submissions: [
        { submissionId: RETURNED, citationStyle: "apa" },
        { submissionId: LATER, citationStyle: "ieee" },
      ],
    });
    expect(calls).toEqual([[expect.stringContaining(call), [ID]]]);
  });

  it("tells a missing session from a refused relation, and throws the rest", async () => {
    const outcome = (code: string) => read(actor(refuse(code)).withActor, "t", ID);
    expect(await outcome("ZD401")).toEqual({ status: "unauthenticated" });
    expect(await outcome("ZD403")).toEqual({ status: "not_found" });
    await expect(outcome("XX000")).rejects.toThrow("refused");
  });

  it("throws on a submission without an id or a style, never a guess", async () => {
    for (const broken of [submitted(LATER, null), submitted(7, "apa")]) {
      const { withActor } = actor(() => [submitted(RETURNED, "apa"), broken]);
      await expect(read(withActor, "t", ID)).rejects.toThrow("gave no style");
    }
  });
});

it("tells an unreadable work from a work without a submission", async () => {
  const none = (rows: object[]) =>
    readWorkSubmissionCitationStyles(actor(() => rows).withActor, "t", ID);
  expect(await none([])).toEqual({ status: "not_found" });
  expect(await none([submitted(null, null)])).toEqual({ status: "ok", submissions: [] });
  await expect(none([{ submissionId: LATER, style: "apa" }])).rejects.toThrow("gave no assignment");
  const mine = readAssignmentSubmissionCitationStyles(actor(() => []).withActor, "t", ID);
  expect(await mine).toEqual({ status: "ok", submissions: [] });
});

it("names a submission to the teacher only by the id that may be shown", async () => {
  const first = "00000000-0000-4000-8000-0000000000c1";
  const second = "00000000-0000-4000-8000-0000000000c2";
  const { withActor } = actor(() => [submitted(RETURNED, "apa"), submitted(LATER, "ieee")]);
  const hidden = withRefs(withActor, { [first]: RETURNED, [second]: LATER }, true);
  expect(await readWorkSubmissionCitationStyles(hidden, "t", ID)).toEqual({
    status: "ok",
    submissions: [
      { submissionId: first, citationStyle: "apa" },
      { submissionId: second, citationStyle: "ieee" },
    ],
  });
});
