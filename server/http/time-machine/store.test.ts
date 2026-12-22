import { expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";
import {
  InMemoryEvidencePayloadStore,
  type InstitutionEvidencePayloadReader,
} from "../../external/storage/index.ts";
import { buildSegmentChain } from "../../../test-support/segment-chain/index.ts";
import { STORAGE_NOT_CONFIGURED } from "../index.ts";

import { createTimeMachineStore } from "./store.ts";

const SAVED_MINUTE = new Date("2026-11-20T12:00:00.000Z");
const SUBMISSION = {
  outcome: "found",
  kind: "submission",
  revision: "2",
  savedMinute: SAVED_MINUTE,
  afterDeadline: false,
};
const LABEL = "oznaka-rada-0001";
const CHECKPOINT = {
  outcome: "found",
  kind: "checkpoint",
  revision: "1",
  savedMinute: SAVED_MINUTE,
  afterDeadline: null,
};

function storeWith(...answers: Record<string, unknown>[][]) {
  return storeWithPayloads(STORAGE_NOT_CONFIGURED, ...answers);
}

function storeWithPayloads(
  payloads: InstitutionEvidencePayloadReader,
  ...answers: Record<string, unknown>[][]
) {
  const query = vi.fn((_sql: string) => {
    const rows = answers.shift();
    if (rows === undefined) throw new Error("unexpected query");
    return rows;
  });
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<Row>(sql: string) {
        const rows = query(sql) as Row[];
        return { rows, rowCount: rows.length };
      },
    });
  return {
    store: createTimeMachineStore(withRefs(withActor, { [LABEL]: DOCUMENT }), payloads),
    query,
  };
}

it("denies draft snapshots to a mentor and rejects an unrelated reader before version reads", async () => {
  const { store, query } = storeWith(
    [{ viewer: "mentor" }],
    [SUBMISSION, CHECKPOINT],
    [{ sent: false }],
    [{ viewer: null }],
  );
  expect(await store.read("synthetic-mentor", "doc-demo", [1])).toEqual({ status: "not_found" });
  expect(await store.read("synthetic-other", "doc-demo", [2])).toEqual({ status: "not_found" });
  expect(query).toHaveBeenCalledTimes(4);
});

it("requires an explicit send for each revision before reading comparison snapshots", async () => {
  const { store, query } = storeWith(
    [{ viewer: "owner" }],
    [SUBMISSION, CHECKPOINT],
    [{ sent: false }],
  );
  expect(await store.read("synthetic-owner", "doc-demo", [1, 2])).toStrictEqual({
    status: "not_found",
  });
  expect(query).toHaveBeenCalledTimes(3);
  expect(query.mock.calls[2]?.[0]).toContain("response_kind = 'done'");
});

it("reads both authorized owner snapshots in revision order", async () => {
  const earlier = { body: "Izmišljena verzija za pregled.", hash: "a".repeat(64) };
  const later = { body: "Izmišljena predaja.", hash: "b".repeat(64) };
  const { store, query } = storeWith(
    [{ viewer: "owner" }],
    [SUBMISSION, CHECKPOINT],
    [{ sent: true }],
    [earlier],
    [later],
    [{ viewer: "owner" }],
  );
  expect(await store.read("synthetic-owner", "doc-demo", [1, 2])).toStrictEqual({
    status: "found",
    snapshots: [earlier, later],
  });
  expect(query.mock.calls[3]?.[0]).toContain("app.read_own_reconstruction_checkpoint");
});

it("rechecks active mentorship after reading a submitted snapshot", async () => {
  const { store, query } = storeWith(
    [{ viewer: "mentor" }],
    [SUBMISSION, CHECKPOINT],
    [{ body: "Izmišljena predaja.", hash: "a".repeat(64) }],
    [{ viewer: null }],
  );
  expect(await store.read("synthetic-mentor", "doc-demo", [2])).toStrictEqual({
    status: "not_found",
  });
  expect(query.mock.calls[2]?.[0]).toContain("outcome = 'submitted'");
  expect(query.mock.calls[3]).toEqual(query.mock.calls[0]);
});

// PRIKAZ-RADA-SRV-POLJA: one version of a submitted work carries the hash of
// the submitted one, read with the query this viewer already uses for it.
it("gives the submitted hash with the submitted version itself, without another read", async () => {
  const submitted = { body: "Izmišljena predaja.", hash: "a".repeat(64) };
  const { store, query } = storeWith(
    [{ viewer: "mentor" }],
    [SUBMISSION, CHECKPOINT],
    [submitted],
    [{ viewer: "mentor" }],
  );
  expect(await store.read("synthetic-mentor", "doc-demo", [2])).toStrictEqual({
    status: "found",
    snapshots: [submitted],
    submittedHash: submitted.hash,
  });
  expect(query).toHaveBeenCalledTimes(4);
});

it("reads the submitted hash for an earlier owner version through the owner's own query", async () => {
  const earlier = { body: "Izmišljena ranija verzija.", hash: "b".repeat(64) };
  const { store, query } = storeWith(
    [{ viewer: "owner" }],
    [SUBMISSION, CHECKPOINT],
    [earlier],
    [{ body: null, hash: "a".repeat(64) }],
    [{ viewer: "owner" }],
  );
  expect(await store.read("synthetic-owner", "doc-demo", [1])).toStrictEqual({
    status: "found",
    snapshots: [earlier],
    submittedHash: "a".repeat(64),
  });
  expect(query.mock.calls[3]?.[0]).toContain("app.read_own_reconstruction_checkpoint");
});

it("gives no submitted hash while the work is not submitted", async () => {
  const saved = { body: "Izmišljena spremljena verzija.", hash: "c".repeat(64) };
  const { store } = storeWith([{ viewer: "owner" }], [CHECKPOINT], [saved], [{ viewer: "owner" }]);
  expect(await store.read("synthetic-owner", "doc-demo", [1])).toStrictEqual({
    status: "found",
    snapshots: [saved],
  });
});

it("is unavailable when the submitted hash cannot be read", async () => {
  const earlier = { body: "Izmišljena ranija verzija.", hash: "b".repeat(64) };
  const { store } = storeWith([{ viewer: "owner" }], [SUBMISSION, CHECKPOINT], [earlier], []);
  expect(await store.read("synthetic-owner", "doc-demo", [1])).toStrictEqual({
    status: "unavailable",
  });
});

// The mentor's earlier version sent for review: the submitted hash comes from
// the verified chain of immutable segments (`finalHashOf`), never from a read
// of the submitted text. Synthetic only: invented ids and Lorem ipsum.
const INSTITUTION = "11111111-1111-4111-8111-111111111111";
const PACKAGE = "pkg-izmisljeni-z1";
const DOCUMENT = "doc-demo";

/** The submitted work's chain in the store, with only the first `keep` segments kept. */
async function chainEndingAt(finals: [string, string], keep = 2) {
  const store = new InMemoryEvidencePayloadStore();
  const { payloads, hashes } = await buildSegmentChain(DOCUMENT, finals);
  for (const [index, canonicalPayload] of payloads.slice(0, keep).entries()) {
    await store.putImmutable({
      institutionId: INSTITUTION,
      evidencePackageId: PACKAGE,
      segmentHash: hashes[index]!,
      canonicalPayload,
    });
  }
  return { store, hashes };
}
async function mentorReadsEarlierVersion(finals: [string, string], keep = 2, ref = DOCUMENT) {
  const { store: payloads, hashes } = await chainEndingAt(finals, keep);
  const earlier = { body: "Izmišljena verzija za pregled.", hash: finals[0] };
  const { store, query } = storeWithPayloads(
    payloads,
    [{ viewer: "mentor" }],
    [SUBMISSION, CHECKPOINT],
    [{ sent: true }],
    [
      // The database answers snake_case keys; built from pairs (naming-convention).
      Object.fromEntries([
        ["outcome", "found"],
        ["institution_id", INSTITUTION],
        ["evidence_package_id", PACKAGE],
        ["segment_hashes", hashes],
      ]),
    ],
    [{ content_hash: earlier.hash, body: earlier.body }],
    [{ viewer: "mentor" }],
  );
  return { result: await store.read("synthetic-mentor", ref, [1]), earlier, query };
}

it("gives the mentor's earlier version the submitted hash from the chain when the text is the same", async () => {
  const same = "c".repeat(64);
  const { result, earlier, query } = await mentorReadsEarlierVersion([same, same]);
  expect(result).toStrictEqual({
    status: "found",
    snapshots: [earlier],
    submittedHash: same,
  });
  // No read of the submitted text: only the source, the one checkpoint and the recheck.
  expect(query.mock.calls.map(([sql]) => sql).join("\n")).not.toContain("outcome = 'submitted'");
  expect(query).toHaveBeenCalledTimes(6);
});

it("gives the same earlier version for the label of the work", async () => {
  const same = "c".repeat(64);
  const { result, earlier } = await mentorReadsEarlierVersion([same, same], 2, LABEL);
  expect(result).toStrictEqual({ status: "found", snapshots: [earlier], submittedHash: same });
});

it("gives the mentor's earlier version the submitted revision's own hash when the text differs", async () => {
  const { result, earlier } = await mentorReadsEarlierVersion(["c".repeat(64), "d".repeat(64)]);
  expect(result).toStrictEqual({
    status: "found",
    snapshots: [earlier],
    submittedHash: "d".repeat(64),
  });
});

it("is unavailable when the submitted revision's segment cannot be verified", async () => {
  const { result } = await mentorReadsEarlierVersion(["c".repeat(64), "d".repeat(64)], 1);
  expect(result).toStrictEqual({ status: "unavailable" });
});
