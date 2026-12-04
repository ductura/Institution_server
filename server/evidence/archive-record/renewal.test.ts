import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  decodeEvidenceRecord,
  hashWith,
  startEvidenceRecord,
  verifyEvidenceRecord,
  type DataObjectHashes,
  type EvidenceRecord,
  type EvidenceRecordTimeStampVerifier,
  type HashAlgorithm,
  type Result,
} from "../../domain/index.ts";

import {
  createEvidenceRecordRenewal,
  planEvidenceRecordRenewal,
  type EvidenceRecordAlarm,
  type EvidenceRecordPolicy,
  type EvidenceRecordStore,
} from "./index.ts";

const DAY = "2026-03-01";
const NOTE = new TextEncoder().encode("invented checkpoint note\n");
const HASHES: DataObjectHashes = {
  "sha-256": hashWith("sha-256", NOTE),
  "sha-512": hashWith("sha-512", NOTE),
  "sha3-256": hashWith("sha3-256", NOTE),
};
const POLICY: EvidenceRecordPolicy = {
  hashAlgorithm: "sha-256",
  renewTimestampBefore: null,
  deprecatedHashAlgorithms: [],
  maxTimestampAgeDays: 365,
};

// A stand-in for a TimeStampToken: SEQUENCE { OCTET STRING digest, UTF8String genTime }.
function fakeToken(digest: Uint8Array, genTime: string): Uint8Array {
  const time = new TextEncoder().encode(genTime);
  const body = [0x04, digest.length, ...digest, 0x0c, time.length, ...time];
  return Uint8Array.of(0x30, body.length, ...body);
}
/** The verification time of the direct checks below: after every genTime used here. */
const NOW = "2030-01-01T00:00:00Z";

const verifyTimeStamp: EvidenceRecordTimeStampVerifier = (token, expected) => {
  const length = token[3]!;
  const digest = token.subarray(4, 4 + length);
  const genTime = new TextDecoder().decode(token.subarray(4 + length + 2));
  return Buffer.from(digest).equals(Buffer.from(expected))
    ? { ok: true, value: { genTime } }
    : { ok: false, error: { code: "DIGEST_MISMATCH", messageKey: "x" } };
};

function fakeStore(): EvidenceRecordStore & { versions: Map<string, Uint8Array[]> } {
  const versions = new Map<string, Uint8Array[]>();
  return {
    versions,
    async read(day) {
      const list = versions.get(day) ?? [];
      const last = list.at(-1);
      return { ok: true, value: last === undefined ? null : { version: list.length, bytes: last } };
    },
    async put(day, version, bytes) {
      const list = versions.get(day) ?? [];
      if (version <= list.length) {
        return Buffer.from(list[version - 1]!).equals(Buffer.from(bytes))
          ? { ok: true, value: "existing" }
          : { ok: false, error: { code: "VERSION_CONFLICT", messageKey: "x" } };
      }
      if (version !== list.length + 1)
        return { ok: false, error: { code: "GAP", messageKey: "x" } };
      versions.set(day, [...list, new Uint8Array(bytes)]);
      return { ok: true, value: "stored" };
    },
  };
}

function harness(overrides: { policy?: EvidenceRecordPolicy; store?: EvidenceRecordStore } = {}) {
  const clock = { now: new Date("2026-03-02T00:00:00Z") };
  const alarms: EvidenceRecordAlarm[] = [];
  const stamped: HashAlgorithm[] = [];
  const store = fakeStore();
  const state = { fail: false, throws: false, policy: overrides.policy ?? POLICY };
  const job = () =>
    createEvidenceRecordRenewal({
      policy: state.policy,
      verifyTimeStamp,
      store: overrides.store ?? store,
      alarm: (event) => alarms.push(event),
      now: () => clock.now,
      timeStamper: async (digest, alg): Promise<Result<Uint8Array>> => {
        if (state.throws) throw new Error("boom");
        if (state.fail) return { ok: false, error: { code: "TSA_DOWN", messageKey: "x" } };
        stamped.push(alg);
        return {
          ok: true,
          value: fakeToken(digest, clock.now.toISOString().replace(/\.\d+Z$/u, "Z")),
        };
      },
    });
  return { clock, alarms, stamped, store, state, job };
}

const signal = new AbortController().signal;

function recordOf(genTime: string, alg: HashAlgorithm = "sha-256"): EvidenceRecord {
  const started = startEvidenceRecord({
    digestAlgorithm: alg,
    reducedHashtree: [],
    timeStamp: fakeToken(createHash("sha256").update("x").digest(), genTime),
  });
  if (!started.ok) throw new Error("fixture");
  return started.value;
}

describe("planEvidenceRecordRenewal", () => {
  const now = new Date("2026-06-01T00:00:00Z");
  const record = recordOf("2026-05-01T00:00:00Z");

  it("needs nothing for a young stamp under the policy algorithm", () => {
    expect(planEvidenceRecordRenewal(record, POLICY, now, "2026-05-01T00:00:00Z")).toEqual({
      kind: "none",
    });
  });

  it("renews the hash tree for a deprecated algorithm and for one that differs from the policy", () => {
    const deprecated = {
      ...POLICY,
      hashAlgorithm: "sha-512" as const,
      deprecatedHashAlgorithms: ["sha-256" as const],
    };
    expect(planEvidenceRecordRenewal(record, deprecated, now, "2026-05-01T00:00:00Z")).toEqual({
      kind: "hashtree",
      alg: "sha-512",
      reason: "algorithm_deprecated",
    });
    expect(
      planEvidenceRecordRenewal(
        record,
        { ...POLICY, hashAlgorithm: "sha3-256" },
        now,
        "2026-05-01T00:00:00Z",
      ),
    ).toEqual({
      kind: "hashtree",
      alg: "sha3-256",
      reason: "algorithm_differs_from_policy",
    });
  });

  it("never plans a chain under a deprecated or a shorter algorithm", () => {
    // The target itself deprecated: no new chain (it would repeat on every run).
    const selfDeprecated = {
      ...POLICY,
      hashAlgorithm: "sha3-256" as const,
      deprecatedHashAlgorithms: ["sha3-256" as const],
    };
    expect(planEvidenceRecordRenewal(record, selfDeprecated, now, "2026-05-01T00:00:00Z")).toEqual({
      kind: "none",
    });
    // A record under SHA-512 never moves down to SHA-256.
    const strong = recordOf("2026-05-01T00:00:00Z", "sha-512");
    expect(planEvidenceRecordRenewal(strong, POLICY, now, "2026-05-01T00:00:00Z")).toEqual({
      kind: "none",
    });
  });

  it("renews the time stamp when it is too old, expiring or unreadable", () => {
    expect(
      planEvidenceRecordRenewal(
        record,
        { ...POLICY, maxTimestampAgeDays: 30 },
        now,
        "2026-04-01T00:00:00Z",
      ),
    ).toEqual({
      kind: "timestamp",
      reason: "timestamp_too_old",
    });
    const expiring = { ...POLICY, renewTimestampBefore: "2026-05-15T00:00:00Z" };
    expect(planEvidenceRecordRenewal(record, expiring, now, "2026-05-01T00:00:00Z")).toEqual({
      kind: "timestamp",
      reason: "tsa_certificate_expiring",
    });
    // Not yet at the cutoff, or already stamped after it: nothing.
    expect(
      planEvidenceRecordRenewal(
        record,
        expiring,
        new Date("2026-05-10T00:00:00Z"),
        "2026-05-01T00:00:00Z",
      ),
    ).toEqual({
      kind: "none",
    });
    expect(planEvidenceRecordRenewal(record, expiring, now, "2026-05-20T00:00:00Z")).toEqual({
      kind: "none",
    });
    expect(planEvidenceRecordRenewal(record, POLICY, now, "not a time")).toEqual({
      kind: "timestamp",
      reason: "generation_time_unreadable",
    });
  });

  it("puts hash-tree renewal before timestamp renewal", () => {
    const both = { ...POLICY, hashAlgorithm: "sha-512" as const, maxTimestampAgeDays: 1 };
    expect(planEvidenceRecordRenewal(record, both, now, "2026-01-01T00:00:00Z").kind).toBe(
      "hashtree",
    );
  });
});

describe("createEvidenceRecordRenewal", () => {
  it("creates version 1, leaves a fresh record alone, then renews the time stamp as version 2", async () => {
    const h = harness({ policy: { ...POLICY, maxTimestampAgeDays: 30 } });
    expect(await h.job().renewDay(DAY, HASHES, signal)).toEqual({
      status: "created",
      version: 1,
      stored: "stored",
    });
    expect(await h.job().renewDay(DAY, HASHES, signal)).toEqual({
      status: "unchanged",
      version: 1,
    });
    const first = h.store.versions.get(DAY)![0]!;

    h.clock.now = new Date("2026-05-01T00:00:00Z");
    expect(await h.job().renewDay(DAY, HASHES, signal)).toEqual({
      status: "renewed",
      version: 2,
      kind: "timestamp",
      stored: "stored",
    });
    const versions = h.store.versions.get(DAY)!;
    expect(versions).toHaveLength(2);
    expect(Buffer.from(versions[0]!).equals(Buffer.from(first))).toBe(true); // never overwritten
    const second = decodeEvidenceRecord(versions[1]!);
    expect(second.ok && second.value.archiveTimeStampSequence[0]).toHaveLength(2);
    expect(second.ok && verifyEvidenceRecord(second.value, HASHES, verifyTimeStamp, NOW).ok).toBe(
      true,
    );
    expect(h.alarms).toEqual([]);
  });

  it("renews the hash tree when the algorithm is deprecated and the result verifies", async () => {
    const h = harness();
    await h.job().renewDay(DAY, HASHES, signal);
    h.state.policy = { ...POLICY, hashAlgorithm: "sha-512", deprecatedHashAlgorithms: ["sha-256"] };
    expect(await h.job().renewDay(DAY, HASHES, signal)).toEqual({
      status: "renewed",
      version: 2,
      kind: "hashtree",
      stored: "stored",
    });
    expect(h.stamped).toEqual(["sha-256", "sha-512"]);
    const record = decodeEvidenceRecord(h.store.versions.get(DAY)![1]!);
    expect(record.ok && record.value.digestAlgorithms).toEqual(["sha-256", "sha-512"]);
    expect(record.ok && verifyEvidenceRecord(record.value, HASHES, verifyTimeStamp, NOW).ok).toBe(
      true,
    );
    // Under the new policy the record is now current.
    expect(await h.job().renewDay(DAY, HASHES, signal)).toEqual({
      status: "unchanged",
      version: 2,
    });
  });

  it("an unavailable time-stamper fails the day with an alarm and stores nothing", async () => {
    const h = harness();
    h.state.fail = true;
    expect(await h.job().renewDay(DAY, HASHES, signal)).toEqual({
      status: "failed",
      code: "time_stamp_unavailable",
    });
    h.state.fail = false;
    h.state.throws = true;
    expect(await h.job().renewDay(DAY, HASHES, signal)).toEqual({
      status: "failed",
      code: "time_stamp_unavailable",
    });
    expect(h.store.versions.size).toBe(0);
    expect(h.alarms).toHaveLength(2);
  });

  it("refuses a stored record that is damaged or no longer verifies, and never writes over it", async () => {
    const h = harness();
    await h.job().renewDay(DAY, HASHES, signal);
    const wrong = {
      ...HASHES,
      "sha-256": hashWith("sha-256", new TextEncoder().encode("another note")),
    };
    expect(await h.job().renewDay(DAY, wrong, signal)).toEqual({
      status: "failed",
      code: "stored_record_unverifiable",
    });
    h.store.versions.set(DAY, [Uint8Array.of(1, 2, 3)]);
    expect(await h.job().renewDay(DAY, HASHES, signal)).toEqual({
      status: "failed",
      code: "stored_record_invalid",
    });
    expect(h.alarms.map((a) => a.code)).toEqual([
      "stored_record_unverifiable",
      "stored_record_invalid",
    ]);
    expect(h.store.versions.get(DAY)).toHaveLength(1);
  });

  it("maps store failures and a version conflict to closed codes", async () => {
    const down: EvidenceRecordStore = {
      read: async () => ({ ok: false, error: { code: "DOWN", messageKey: "x" } }),
      put: async () => ({ ok: false, error: { code: "DOWN", messageKey: "x" } }),
    };
    const unavailable = harness({ store: down });
    expect(await unavailable.job().renewDay(DAY, HASHES, signal)).toEqual({
      status: "failed",
      code: "store_unavailable",
    });

    const conflict: EvidenceRecordStore = {
      read: async () => ({ ok: true, value: null }),
      put: async () => ({ ok: false, error: { code: "VERSION_CONFLICT", messageKey: "x" } }),
    };
    const raced = harness({ store: conflict });
    expect(await raced.job().renewDay(DAY, HASHES, signal)).toEqual({
      status: "failed",
      code: "version_conflict",
    });

    const throwing: EvidenceRecordStore = {
      read: async () => {
        throw new Error("boom");
      },
      put: down.put,
    };
    expect(await harness({ store: throwing }).job().renewDay(DAY, HASHES, signal)).toEqual({
      status: "failed",
      code: "store_unavailable",
    });
  });

  it("refuses bad input and an aborted slot without an alarm for the caller's own mistakes", async () => {
    const h = harness();
    expect(await h.job().renewDay("2026-3-1", HASHES, signal)).toEqual({
      status: "failed",
      code: "input_invalid",
    });
    expect(await h.job().renewDay(DAY, {}, signal)).toEqual({
      status: "failed",
      code: "input_invalid",
    });
    h.state.policy = { ...POLICY, maxTimestampAgeDays: 0 };
    expect(await h.job().renewDay(DAY, HASHES, signal)).toEqual({
      status: "failed",
      code: "policy_invalid",
    });
    for (const policy of [
      { ...POLICY, deprecatedHashAlgorithms: ["sha-256" as const] },
      { ...POLICY, renewTimestampBefore: "2026-02-31T00:00:00Z" },
      { ...POLICY, renewTimestampBefore: "2026-13-01T00:00:00Z" },
    ]) {
      h.state.policy = policy;
      expect(await h.job().renewDay(DAY, HASHES, signal)).toEqual({
        status: "failed",
        code: "policy_invalid",
      });
    }
    h.state.policy = POLICY;
    const aborted = new AbortController();
    aborted.abort();
    expect(await h.job().renewDay(DAY, HASHES, aborted.signal)).toEqual({
      status: "failed",
      code: "aborted",
    });
    expect(h.alarms).toEqual([]);
    expect(h.store.versions.size).toBe(0);
  });

  it("an alarm that throws does not fail the day", async () => {
    const h = harness();
    h.state.fail = true;
    const job = createEvidenceRecordRenewal({
      policy: POLICY,
      verifyTimeStamp,
      store: h.store,
      now: () => h.clock.now,
      alarm: () => {
        throw new Error("pager down");
      },
      timeStamper: async () => ({ ok: false, error: { code: "TSA_DOWN", messageKey: "x" } }),
    });
    expect(await job.renewDay(DAY, HASHES, signal)).toEqual({
      status: "failed",
      code: "time_stamp_unavailable",
    });
  });
});
