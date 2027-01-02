import { expect, it, vi } from "vitest";

import { buildV4Work } from "../../../test-support/v4-work/index.ts";
import { reversedReads } from "../../../test-support/reversed-reads/index.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";

import type { ProcessSummaryV1 } from "./details.ts";
import { readProcessSummaryDetails } from "./reader.ts";
import type { SessionWordsCounter } from "./session-words.ts";

// Every id and text of the work is invented (test-support/v4-work).
const SUMMARY: ProcessSummaryV1 = {
  summaryFormat: "ductus-process-summary-v1",
  sessions: { evidenceKind: "observed", breakAboveMinutes: 30, count: 0, items: [] },
  pastes: { evidenceKind: "observed", listedAboveCharacters: 200, listed: [], smallerCount: 0 },
  gaps: { evidenceKind: "observed", items: [] },
  recordState: "complete",
};

it("counts over the segments in the chain's order when reads end in reverse", async () => {
  const work = await buildV4Work();
  const stored = new Map(
    work.hashes.map((hash, index) => [hash, new TextEncoder().encode(work.segments[index]!)]),
  );
  const reads = reversedReads<
    Parameters<InstitutionEvidencePayloadReader["readImmutable"]>[0],
    Awaited<ReturnType<InstitutionEvidencePayloadReader["readImmutable"]>>
  >(
    async ({ segmentHash }) => ({ status: "found", bytes: stored.get(segmentHash)! }),
    ({ segmentHash }) => segmentHash,
  );
  const count = vi.fn<SessionWordsCounter["count"]>(async () => []);

  const result = await readProcessSummaryDetails(
    async (payloads) => {
      await Promise.all(
        work.hashes.map((segmentHash) =>
          payloads.readImmutable({
            institutionId: "00000000-0000-4000-8000-000000000001",
            evidencePackageId: "demo-paket-v4",
            segmentHash,
          }),
        ),
      );
      return { status: "ok", body: JSON.stringify(SUMMARY) };
    },
    { readImmutable: reads.read },
    async () => ({ status: "found", marks: [] }),
    undefined,
    { count },
  );

  expect(result.status).toBe("ok");
  expect(work.hashes.length).toBeGreaterThan(1);
  expect(reads.seen.ended).toEqual([...work.hashes].reverse());
  expect(count.mock.calls[0]?.[0]).toBe(work.hashes.at(-1));
  expect(count.mock.calls[0]?.[1]).toEqual(
    work.segments.map((text) => JSON.parse(text) as unknown),
  );
});
