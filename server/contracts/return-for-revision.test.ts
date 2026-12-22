import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { validateInput } from "./generated/index.ts";
import { ReturnForRevisionInput } from "./routes/index.ts";

const id = "work.return-for-revision.post";
const submission = "00000000-0000-4000-8000-000000000a05";
const comment = "Dopuni uvod.";

function check(input: unknown, valid: boolean) {
  expect(Value.Check(ReturnForRevisionInput, input)).toBe(valid);
  expect(validateInput(id, "body", input)).toBe(valid);
}

describe("the submission a teacher returns for revision", () => {
  it("accepts a pinned submission with or without a deadline and keeps old clients working", () => {
    check({ comment }, true);
    check({ comment, expectedSubmissionId: submission }, true);
    check(
      { comment, expectedSubmissionId: submission, revisionDueAt: "2027-01-21T22:59:59Z" },
      true,
    );
  });

  it("never treats a malformed submission identifier as an omitted one", () => {
    for (const expectedSubmissionId of [
      null,
      1,
      "",
      "doc-a",
      submission.toUpperCase(),
      submission + "\n",
    ]) {
      check({ comment, expectedSubmissionId }, false);
    }
    check({ expectedSubmissionId: submission }, false);
    check({ comment, submissionId: submission }, false);
  });
});
