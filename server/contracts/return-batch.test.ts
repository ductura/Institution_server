import { describe, expect, it } from "vitest";

import { validateInput } from "./generated/index.ts";

const operation = "teacher.returns-for-revision.post";
const id = "00000000-0000-4000-8000-000000000a05";
const batch = {
  requestKey: "00000000-0000-4000-8000-0000000000b1",
  documentIds: ["doc-a", "doc-b"],
  comment: "Dopuni uvod.",
};

describe("submission identities in the teacher's batch return", () => {
  it("allows explicit absence next to a selected submission and preserves legacy input", () => {
    expect(validateInput(operation, "body", batch)).toBe(true);
    expect(validateInput(operation, "body", { ...batch, expectedSubmissionIds: [id, null] })).toBe(
      true,
    );
  });

  it("rejects malformed, empty and oversized lists before the length and identity checks", () => {
    for (const expectedSubmissionIds of [
      null,
      [],
      [id, ""],
      ["doc-a", null],
      [id.toUpperCase(), null],
      Array(201).fill(null),
    ]) {
      expect(validateInput(operation, "body", { ...batch, expectedSubmissionIds })).toBe(false);
    }
  });
});
