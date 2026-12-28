// T13 crosses the rules response and the independently decoded evidence segment.
import { createHash } from "node:crypto";
import { Value } from "@sinclair/typebox/value";
import { expect, it } from "vitest";
import { FormatRules } from "../../server/contracts/index.ts";
import { isEvidenceSegmentV5 } from "../../server/domain/forensics/index.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
function accepts(profileId: unknown, packageVersion: unknown) {
  return isEvidenceSegmentV5({
    evidenceSchema: "ductus-evidence-segment-v5",
    canonicalization: "RFC8785-JCS",
    hashAlgorithm: "sha256",
    documentId: "work-a",
    sessionId: "session-a",
    segmentId: "segment-a",
    sequenceFrom: 1,
    sequenceTo: 1,
    observedStartedAt: "2026-12-20T10:00:00.000Z",
    observedEndedAt: "2026-12-20T10:00:00.000Z",
    initialDocumentHash: sha("a"),
    finalDocumentHash: sha("b"),
    predecessorSegmentHash: null,
    captureContext: { editorModel: "prosemirror", transactionFormat: "ductus-edit-steps-v4" },
    evidenceProfileId: "standard-v1",
    events: [
      {
        sequence: 1,
        beforeDocumentHash: sha("a"),
        afterDocumentHash: sha("b"),
        source: "lekta",
        steps: [
          {
            stepType: "replace",
            from: 1,
            to: 1,
            slice: { content: [{ type: "text", text: "b" }] },
          },
        ],
        lektaSuggestion: {
          suggestionId: "aaaaaaaa-aaaa-4000-8000-000000000001",
          profileId,
          packageVersion,
          ruleId: "spelling",
          textSha256: sha("b"),
        },
      },
    ],
  });
}

it.each([
  ["a", "0.0.0", true],
  ["unit-2", "1.2.3", true],
  ["x".repeat(120), "1.0." + "2".repeat(36), true],
  ["x".repeat(121), "0.0.0", false],
  ["x", "1.0." + "2".repeat(37), false],
  ["", "1.2.3", false],
  ["a--b", "1.2.3", false],
  ["A", "0.0.0", false],
  ["a", "1.2", false],
  ["a", "v1.2.3", false],
  ["a", "1.2.3-rc", false],
  ["a", null, false],
  [1, "1.2.3", false],
] as const)(
  "T13: profile %j and version %j agree in the package and event",
  (profileId, packageVersion, valid) => {
    expect(
      Value.Check(FormatRules.properties.facultyRules, {
        profileId,
        packageVersion,
        citationStyle: null,
        rules: [],
      }),
    ).toBe(valid);
    expect(accepts(profileId, packageVersion)).toBe(valid);
  },
);
