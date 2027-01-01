import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { submissionContentsSha256, type SubmissionElement } from "./index.ts";

const PICTURE = { kind: "picture", name: null, version: 1, sha256: "1".repeat(64) } as const;
const DATA = { kind: "dataset", name: "anketa.csv", version: 2, sha256: "2".repeat(64) } as const;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("submissionContentsSha256", () => {
  it("is the digest of one line per element, in the order of the list", () => {
    const lines = `picture\t1\t${"1".repeat(64)}\ndataset\t2\t${"2".repeat(64)}\n`;
    expect(submissionContentsSha256([PICTURE, DATA])).toBe(sha(lines));
    expect(submissionContentsSha256([DATA, PICTURE])).not.toBe(sha(lines));
    expect(submissionContentsSha256([])).toBe(sha(""));
  });

  it("does not depend on the names, but on every version and every hash", () => {
    const list: SubmissionElement[] = [PICTURE, DATA];
    const digest = submissionContentsSha256(list);
    expect(submissionContentsSha256([PICTURE, { ...DATA, name: null }])).toBe(digest);
    expect(submissionContentsSha256([PICTURE, { ...DATA, version: 3 }])).not.toBe(digest);
    expect(submissionContentsSha256([PICTURE, { ...DATA, kind: "code" }])).not.toBe(digest);
    expect(submissionContentsSha256([PICTURE, { ...DATA, sha256: "3".repeat(64) }])).not.toBe(
      digest,
    );
  });
});
