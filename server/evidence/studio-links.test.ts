import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import {
  isEvidenceSegment,
  replayEvidenceSegmentsV2,
  REVISION_ZERO_V5_JCS,
  type EvidenceSegment,
} from "../domain/index.ts";
import { createEditStepsV5Replayer } from "../external/storage/index.ts";

import { studioLinksOf } from "./studio-links.ts";

const bytes = readFileSync(new URL("./fixtures/studio-v5.json", import.meta.url), "utf8");
function fixture(text = bytes): EvidenceSegment {
  const segment: unknown = JSON.parse(text);
  if (!isEvidenceSegment(segment)) throw new Error("invalid fixture");
  return segment;
}
const replay = (segment: EvidenceSegment) =>
  replayEvidenceSegmentsV2(
    JSON.parse(REVISION_ZERO_V5_JCS),
    [segment],
    createEditStepsV5Replayer(),
  );
it("replays browser v5 defaults through import, undo and redo with one receipt", async () => {
  const segment = fixture();
  expect((await replay(segment)).ok).toBe(true);
  const links = studioLinksOf(segment);
  expect(links).toHaveLength(1);
  expect(links?.[0]?.projectionHashes).toHaveLength(6);
});
it("refuses a changed removed-range hash, including in browser compatibility mode", async () => {
  const segment = fixture(
    bytes.replace(/"removedSha256":"[0-9a-f]{64}"/gu, '"removedSha256":"' + "1".repeat(64) + '"'),
  );
  expect((await replay(segment)).ok).toBe(false);
});
it("rejects unstamped content, duplicate blocks and an inconsistent export instant", () => {
  expect(studioLinksOf(fixture(bytes.replace('"marks":[{"type":"imported"}],', "")))).toBeNull();
  expect(
    studioLinksOf(fixture(bytes.replace("blk_" + "1".repeat(32), "blk_" + "0".repeat(32)))),
  ).toBeNull();
  expect(
    studioLinksOf(fixture(bytes.replace("2026-12-01T10:00:00.000Z", "2026-12-01T11:00:00.000Z"))),
  ).toBeNull();
});
it("a changed body cannot match the same verified ZIP projection", () => {
  const original = studioLinksOf(fixture())![0]!;
  const modified = studioLinksOf(fixture(bytes.replace("Uvala", "Rijeka")))![0]!;
  expect(modified.blockIds).toEqual(original.blockIds);
  expect(modified.projectionHashes[0]).not.toEqual(original.projectionHashes[0]);
});
