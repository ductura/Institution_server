import { describe, expect, it } from "vitest";

import {
  evidencePayloadExceedsLimit,
  isEvidencePackageId,
  isEvidenceSegmentDescriptorV2,
  validateEvidenceIngestCommandV2,
  type EvidenceIngestCommandV2,
} from "./evidence-ingest.ts";
import { MAX_EVIDENCE_SEGMENT_BYTES } from "../../domain/forensics/evidence-chain-v2.ts";
import { loadGoldenVectors } from "../../domain/forensics/golden-vectors/load.ts";
import {
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
  MAX_EVIDENCE_PROFILE_ID_LENGTH,
} from "../../domain/forensics/evidence-segment-v2.ts";

const payload = '{"evidenceSchema":"ductus-evidence-segment-v2"}';

function validCommand(): EvidenceIngestCommandV2 {
  return {
    clientRequestId: "req-1",
    canonicalPayload: payload,
    descriptor: {
      evidencePackageId: "evidence-1",
      documentId: "doc-1",
      sessionId: "session-1",
      segmentId: "segment-1",
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      evidenceProfileId: "standard-v1",
      sequenceFrom: 1,
      sequenceTo: 1,
      eventCount: 1,
      observedStartedAt: "2026-10-03T06:00:00.000Z",
      observedEndedAt: "2026-10-03T06:01:00.000Z",
      segmentHash: "a".repeat(64),
      predecessorSegmentHash: null,
      payloadBytes: new TextEncoder().encode(payload).byteLength,
    },
  };
}

describe("evidence ingest v2 boundary", () => {
  it("accepts a structurally coherent v2 envelope", () => {
    expect(validateEvidenceIngestCommandV2(validCommand())).toBe(true);
  });

  it("fails closed on size, chronology, range and hash-shape mismatches", () => {
    expect(
      validateEvidenceIngestCommandV2({
        ...validCommand(),
        descriptor: { ...validCommand().descriptor, payloadBytes: 1 },
      }),
    ).toBe(false);

    expect(
      validateEvidenceIngestCommandV2({
        ...validCommand(),
        descriptor: {
          ...validCommand().descriptor,
          observedStartedAt: "2026-10-03T06:02:00.000Z",
          observedEndedAt: "2026-10-03T06:01:00.000Z",
        },
      }),
    ).toBe(false);

    expect(
      validateEvidenceIngestCommandV2({
        ...validCommand(),
        descriptor: {
          ...validCommand().descriptor,
          sequenceTo: 2,
          eventCount: 1,
        },
      }),
    ).toBe(false);

    expect(
      validateEvidenceIngestCommandV2({
        ...validCommand(),
        descriptor: {
          ...validCommand().descriptor,
          segmentHash: "sha256:not-a-wire-hash",
        },
      }),
    ).toBe(false);
  });

  it("counts the events of a range exactly, up to the largest safe integer", () => {
    const { accepted, rejected } = loadGoldenVectors().sequenceRanges;
    const withRange = (range: { sequenceFrom: number; sequenceTo: number; eventCount: number }) =>
      isEvidenceSegmentDescriptorV2({
        ...validCommand().descriptor,
        sequenceFrom: range.sequenceFrom,
        sequenceTo: range.sequenceTo,
        eventCount: range.eventCount,
      });
    expect(accepted.length).toBeGreaterThanOrEqual(6);
    for (const range of accepted) expect(withRange(range), range.name).toBe(true);
    for (const range of rejected) expect(withRange(range), range.name).toBe(false);

    // In a double, from + count - 1 rounds each of these back to the end of
    // the range, so a check written that way takes them.
    const rounding = rejected.filter((range) => range.name.startsWith("rounding"));
    expect(rounding).toHaveLength(3);
    for (const { sequenceFrom, sequenceTo, eventCount } of rounding) {
      expect(sequenceFrom + eventCount - 1).toBe(sequenceTo);
      expect(sequenceTo - sequenceFrom).not.toBe(eventCount - 1);
    }
  });

  it("refuses a range of no event and one that ends before it starts, also where the count agrees with it", () => {
    const { rejected } = loadGoldenVectors().sequenceRanges;
    const refuses = (name: string) => {
      const { sequenceFrom, sequenceTo, eventCount } = rejected.find(
        (range) => range.name === name,
      )!;
      const range = { sequenceFrom, sequenceTo, eventCount };
      expect(isEvidenceSegmentDescriptorV2({ ...validCommand().descriptor, ...range }), name).toBe(
        false,
      );
      return range;
    };
    expect(isEvidenceSegmentDescriptorV2(validCommand().descriptor)).toBe(true);
    // to - from = count - 1 holds for these three, so it is not that equation
    // which refuses them: a range holds an event and does not end before it starts.
    for (const name of ["empty-range", "empty-range-above-one", "negative-count"]) {
      const { sequenceFrom, sequenceTo, eventCount } = refuses(name);
      expect(sequenceTo - sequenceFrom, name).toBe(eventCount - 1);
      expect(eventCount, name).toBeLessThan(1);
      expect(sequenceTo, name).toBeLessThan(sequenceFrom);
    }
    expect(refuses("empty-range-above-one")).toEqual({
      sequenceFrom: 5,
      sequenceTo: 4,
      eventCount: 0,
    });
    // Each of the two rules where the other one is kept.
    expect(refuses("no-event-in-one-number")).toEqual({
      sequenceFrom: 1,
      sequenceTo: 1,
      eventCount: 0,
    });
    expect(refuses("end-before-start")).toEqual({ sequenceFrom: 2, sequenceTo: 1, eventCount: 1 });
  });

  it("accepts only whole UTC minutes as observed times (D-24)", () => {
    const withTimes = (times: Partial<EvidenceIngestCommandV2["descriptor"]>) =>
      validateEvidenceIngestCommandV2({
        ...validCommand(),
        descriptor: { ...validCommand().descriptor, ...times },
      });

    // One minute at both ends is a segment within that minute.
    expect(withTimes({ observedEndedAt: "2026-10-03T06:00:00.000Z" })).toBe(true);
    for (const time of [
      "2026-10-03T06:00:30.000Z",
      "2026-10-03T06:00:00.001Z",
      "2026-10-03T06:00:59.999Z",
      "2026-10-03T08:00:00.000+02:00",
      "2026-10-03T06:00:00Z",
    ]) {
      expect(withTimes({ observedStartedAt: time })).toBe(false);
      expect(withTimes({ observedEndedAt: time })).toBe(false);
    }
  });

  it("rejects descriptors with unknown fields", () => {
    expect(
      validateEvidenceIngestCommandV2({
        ...validCommand(),
        descriptor: { ...validCommand().descriptor, authorRole: "teacher" },
      } as unknown as EvidenceIngestCommandV2),
    ).toBe(false);
  });

  it.each([
    ["principalId", "student-izmisljeni-2"],
    ["author", "student-izmisljeni-2"],
    ["actor", { id: "student-izmisljeni-2" }],
    ["authorizationContext", { currentTime: "2026-10-03T06:00:00.000Z" }],
    ["extra", undefined],
  ])("rejects a command that carries %s next to its three fields", (key, value) => {
    expect(
      validateEvidenceIngestCommandV2({
        ...validCommand(),
        [key]: value,
      } as unknown as EvidenceIngestCommandV2),
    ).toBe(false);
  });

  it("uses the one segment limit, in bytes, for the payload and for the declared size", () => {
    expect(evidencePayloadExceedsLimit("a".repeat(MAX_EVIDENCE_SEGMENT_BYTES))).toBe(false);
    expect(evidencePayloadExceedsLimit("a".repeat(MAX_EVIDENCE_SEGMENT_BYTES + 1))).toBe(true);
    // Two bytes per character: half the characters already fill the limit.
    expect(evidencePayloadExceedsLimit("č".repeat(MAX_EVIDENCE_SEGMENT_BYTES / 2))).toBe(false);
    expect(evidencePayloadExceedsLimit("č".repeat(MAX_EVIDENCE_SEGMENT_BYTES / 2) + "a")).toBe(
      true,
    );

    const atLimit = "a".repeat(MAX_EVIDENCE_SEGMENT_BYTES);
    const sized = (canonicalPayload: string, payloadBytes: number) =>
      validateEvidenceIngestCommandV2({
        ...validCommand(),
        canonicalPayload,
        descriptor: { ...validCommand().descriptor, payloadBytes },
      });
    expect(sized(atLimit, MAX_EVIDENCE_SEGMENT_BYTES)).toBe(true);
    expect(sized(atLimit + "a", MAX_EVIDENCE_SEGMENT_BYTES + 1)).toBe(false);
    // A declared size over the limit is never valid, whatever the payload is.
    expect(sized(payload, MAX_EVIDENCE_SEGMENT_BYTES + 1)).toBe(false);
  });

  it("bounds the declared size in the descriptor on its own, with no payload to compare it to", () => {
    const declaring = (payloadBytes: number) =>
      isEvidenceSegmentDescriptorV2({ ...validCommand().descriptor, payloadBytes });
    expect(declaring(MAX_EVIDENCE_SEGMENT_BYTES)).toBe(true);
    expect(declaring(MAX_EVIDENCE_SEGMENT_BYTES + 1)).toBe(false);
    expect(declaring(Number.MAX_SAFE_INTEGER)).toBe(false);
    expect(declaring(0)).toBe(false);
  });

  it("bounds the evidence profile id like the segment and the receipt do", () => {
    const withProfile = (evidenceProfileId: string) =>
      validateEvidenceIngestCommandV2({
        ...validCommand(),
        descriptor: { ...validCommand().descriptor, evidenceProfileId },
      });
    expect(withProfile("p".repeat(MAX_EVIDENCE_PROFILE_ID_LENGTH))).toBe(true);
    expect(withProfile("p".repeat(MAX_EVIDENCE_PROFILE_ID_LENGTH + 1))).toBe(false);
    // Written out: the descriptor has its own copy of the check.
    expect(withProfile("p".repeat(120))).toBe(true);
    expect(withProfile("p".repeat(121))).toBe(false);
  });

  it("takes only package ids that are safe as one object key segment", () => {
    const withPackage = (evidencePackageId: string) =>
      validateEvidenceIngestCommandV2({
        ...validCommand(),
        descriptor: { ...validCommand().descriptor, evidencePackageId },
      });
    // The gateway and the payload store share this one check.
    for (const id of ["a", "0", "evidence-1", "a_b-c", "a".repeat(128)]) {
      expect(isEvidencePackageId(id)).toBe(true);
      expect(withPackage(id)).toBe(true);
    }
    for (const id of ["", "Evidence-1", "-a", "a/b", "..", "a.b", "a\n", "ａ", "a".repeat(129)]) {
      expect(isEvidencePackageId(id)).toBe(false);
      expect(withPackage(id)).toBe(false);
    }
  });
});

// DAN-343 (contract on #896), ED-D-AITRANSFER-SRV: a descriptor names the
// schema v2, v3 or v4 and nothing else.
describe("evidence ingest descriptor schema (v3)", () => {
  const withSchema = (evidenceSchema: unknown) => ({
    ...validCommand().descriptor,
    evidenceSchema,
  });

  it("accepts v2, v3 and v4", () => {
    expect(isEvidenceSegmentDescriptorV2(withSchema("ductus-evidence-segment-v2"))).toBe(true);
    expect(isEvidenceSegmentDescriptorV2(withSchema("ductus-evidence-segment-v3"))).toBe(true);
    expect(isEvidenceSegmentDescriptorV2(withSchema("ductus-evidence-segment-v4"))).toBe(true);
  });

  it.each([
    "ductus-evidence-segment-v1",
    "ductus-evidence-segment-v5",
    "ductus-evidence-segment-V3",
    "ductus-evidence-segment-V4",
    "",
    null,
  ])("refuses %s", (schema) => {
    expect(isEvidenceSegmentDescriptorV2(withSchema(schema))).toBe(false);
  });
});
