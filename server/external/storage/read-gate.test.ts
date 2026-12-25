// IP-17: one limit of evidence reads for the whole process, shared fairly
// between works. Works, texts and credentials are invented.
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import { EVIDENCE_READ_AHEAD, orderedReads } from "../../domain/index.ts";

import {
  InstitutionRoutedPayloadStore,
  type DomainPayloadStore,
} from "./institution-routed-payload-store.ts";
import { PROCESS_EVIDENCE_READS, readGate, type ReadGate } from "./read-gate.ts";
import { S3EvidencePayloadStore } from "./s3-evidence-payload-store.ts";
import { S3SecretCredentials } from "./s3-signature.ts";

const INSTITUTION = "00000000-0000-4000-8000-00000000000a";

/** Lets everything that can go on without a finished read go on. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Reads that end only when told to, in the order they started. */
function manual(gate: ReadGate) {
  const started: string[] = [];
  const open: { name: string; end: () => void; fail: () => void }[] = [];
  const ask = (work: string, name = work) =>
    gate(work, () => {
      started.push(name);
      return new Promise<string>((resolve, reject) =>
        open.push({
          name,
          end: () => resolve(name),
          fail: () => reject(new Error("izmisljena pogreska")),
        }),
      );
    });
  const endOldest = async () => {
    open.shift()!.end();
    await settled();
  };
  return { started, open, ask, endOldest };
}

describe("readGate", () => {
  it("never runs more reads than its limit, and runs them all", async () => {
    const { started, open, ask, endOldest } = manual(readGate(3));
    const reads = Array.from({ length: 10 }, (_, i) => ask(`rad-${i % 4}`, `${i}`));
    await settled();
    expect(open).toHaveLength(3);
    while (open.length > 0) {
      expect(open.length).toBeLessThanOrEqual(3);
      await endOldest();
    }
    expect((await Promise.all(reads)).map(Number)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(started).toHaveLength(10);
  });

  it("gives a free place to the waiting work with the fewest reads, not to the longest queue", async () => {
    const { started, ask, endOldest } = manual(readGate(4));
    for (let i = 0; i < 20; i++) void ask("dug");
    await settled();
    void ask("kratak-1");
    void ask("kratak-2");
    await endOldest();
    await endOldest();
    expect(started).toEqual(["dug", "dug", "dug", "dug", "kratak-1", "kratak-2"]);
  });

  it("serves equal works in turn, and one work in the order of asking", async () => {
    const { started, ask, endOldest } = manual(readGate(1));
    // Holds the only place until all three wait.
    void ask("prvi");
    for (const work of ["a", "b", "c"]) {
      for (let i = 1; i <= 3; i++) void ask(work, `${work}${i}`);
    }
    await settled();
    for (let i = 0; i < 9; i++) await endOldest();
    expect(started).toEqual(["prvi", "a1", "b1", "c1", "a2", "b2", "c2", "a3", "b3", "c3"]);
  });

  it("gives the place back when a read fails, in either way", async () => {
    const gate = readGate(1);
    const { open, ask } = manual(gate);
    const failing = ask("a");
    const thrown = gate("a", () => {
      throw new Error("izmisljena pogreska prije citanja");
    });
    const last = ask("b");
    await settled();
    const outcomes = Promise.allSettled([failing, thrown]);
    open.shift()!.fail();
    expect((await outcomes).map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    await settled();
    open.shift()!.end();
    await expect(last).resolves.toBe("b");
  });

  it.each([0, -1, 1.5, Number.NaN])("refuses a limit of %s", (limit) => {
    expect(() => readGate(limit)).toThrow(RangeError);
  });

  it("leaves room for a second chain beside one that reads as far ahead as it may", () => {
    expect(PROCESS_EVIDENCE_READS).toBeGreaterThanOrEqual(2 * EVIDENCE_READ_AHEAD);
  });
});

const texts = (work: string, count: number) =>
  Array.from({ length: count }, (_, i) => `{"tekst":"izmisljeni ${work} ${i}"}`);
const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * An S3 bucket that serves at most `capacity` requests at once, each in
 * `delayMs`; a request over the capacity waits in the bucket, and its deadline
 * runs meanwhile.
 */
function slowBucket(objects: Map<string, string>, capacity: number, delayMs: number) {
  let serving = 0;
  let most = 0;
  let inFlight = 0;
  const queue: (() => void)[] = [];
  const fetch = async (url: URL | string | Request, init?: RequestInit) => {
    most = Math.max(most, ++inFlight);
    try {
      if (serving >= capacity) await new Promise<void>((resolve) => queue.push(resolve));
      else serving++;
      await sleep(delayMs);
      const next = queue.shift();
      if (next) next();
      else serving--;
      init?.signal?.throwIfAborted();
      const hash = /[0-9a-f]{64}/.exec(String(url))![0];
      return new Response(objects.get(hash), { status: 200 });
    } finally {
      inFlight--;
    }
  };
  return { fetch: fetch as typeof globalThis.fetch, most: () => most };
}

function routedStore(
  fetch: typeof globalThis.fetch,
  requestTimeoutMs: number,
  gate?: ReadGate,
): InstitutionRoutedPayloadStore {
  const endpoint = "http://127.0.0.1:9100";
  const s3 = new S3EvidencePayloadStore({
    endpoint,
    region: "eu-central-1",
    bucket: "izmisljeni-bucket",
    storageDomain: "fak-a-eu-1",
    credentials: new S3SecretCredentials({
      accessKeyId: "fake-id",
      secretAccessKey: "fake-secret",
    }),
    requestTimeoutMs,
    allowPlainHttpOnLoopback: true,
    capability: {
      provider: "fake-s3",
      endpoint,
      conditionalWrite: "verified",
      checksumEcho: "verified",
      verifiedOn: "2026-10-11",
      contractTest: "unit/fake-s3",
    },
    fetch,
    warn: () => undefined,
  });
  const store: DomainPayloadStore = {
    verifyIdentity: async () => ({ status: "verified" }),
    putImmutable: (input) => s3.putImmutable(input),
    readImmutable: (input) => s3.readImmutable(input),
  };
  return new InstitutionRoutedPayloadStore(
    [{ label: "fak-a", institutionId: INSTITUTION, store }],
    () => undefined,
    gate,
  );
}

/** Reads whole chains at once, each through its own store, as submissions do. */
async function submitTogether(options: {
  works: { name: string; segments: number }[];
  gate?: ReadGate;
}) {
  const chains = options.works.map(({ name, segments }) => ({
    name,
    texts: texts(name, segments),
  }));
  const objects = new Map(chains.flatMap(({ texts }) => texts.map((t) => [hashOf(t), t] as const)));
  // The bucket keeps up with the process limit and no more. A read gets ten
  // times the time one takes.
  const bucket = slowBucket(objects, PROCESS_EVIDENCE_READS, 40);
  const finished: string[] = [];
  const results = await Promise.all(
    chains.map(async ({ name, texts }) => {
      const store = routedStore(bucket.fetch, 400, options.gate);
      let failed = 0;
      const take = orderedReads({
        to: texts.length,
        read: (index) =>
          store.readImmutable({
            institutionId: INSTITUTION,
            evidencePackageId: name,
            segmentHash: hashOf(texts[index]!),
          }),
      });
      for (let i = 0; i < texts.length; i++) if ((await take(i)).status !== "found") failed++;
      finished.push(name);
      return failed;
    }),
  );
  return { failed: results.filter((n) => n > 0).length, most: bucket.most(), finished };
}

const equalWorks = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ name: `rad-${i}`, segments: 40 }));

/** No limit at all: what the process did before. */
const ungated: ReadGate = (_work, read) => read();

describe("submissions at the same time on slow storage (IP-17)", () => {
  it.each([1, 10, 50])(
    "%i at once: every one finishes, none times out because of the others",
    async (count) => {
      const { failed, most } = await submitTogether({ works: equalWorks(count) });
      expect(failed).toBe(0);
      expect(most).toBeLessThanOrEqual(PROCESS_EVIDENCE_READS);
    },
    30_000,
  );

  it("without the limit the same 50 do time out, so the test above measures it", async () => {
    const { failed, most } = await submitTogether({ works: equalWorks(50), gate: ungated });
    expect(most).toBeGreaterThan(PROCESS_EVIDENCE_READS);
    expect(failed).toBeGreaterThan(0);
  }, 30_000);

  it("one long work does not hold back the short ones", async () => {
    const works = [{ name: "dug", segments: 2_000 }, ...equalWorks(9)];
    const { failed, finished } = await submitTogether({ works });
    expect(failed).toBe(0);
    expect(finished.at(-1)).toBe("dug");
  }, 30_000);
});

describe("the deadline of a read", () => {
  it("starts when the read gets its place, not while it waits", async () => {
    const [text] = texts("rad", 1) as [string];
    const bucket = slowBucket(new Map([[hashOf(text), text]]), 1, 10);
    const gate = readGate(1);
    const store = routedStore(bucket.fetch, 100, gate);
    let release = (): void => undefined;
    const taken = gate("drugi", () => new Promise<void>((resolve) => (release = resolve)));
    const read = store.readImmutable({
      institutionId: INSTITUTION,
      evidencePackageId: "rad",
      segmentHash: hashOf(text),
    });
    await sleep(300);
    release();
    await taken;
    expect((await read).status).toBe("found");
  });

  it("two stores of one process share its one limit", async () => {
    const read = vi.fn(() => new Promise<never>(() => undefined));
    const store = () =>
      new InstitutionRoutedPayloadStore(
        [
          {
            label: "fak-a",
            institutionId: INSTITUTION,
            store: {
              verifyIdentity: async () => ({ status: "verified" }),
              putImmutable: async () => ({ status: "stored", storageRef: "fake:ref" }),
              readImmutable: read,
            },
          },
        ],
        () => undefined,
      );
    for (const each of [store(), store()]) {
      for (let i = 0; i < PROCESS_EVIDENCE_READS; i++) {
        void each.readImmutable({
          institutionId: INSTITUTION,
          evidencePackageId: `rad-${i}`,
          segmentHash: hashOf(`${i}`),
        });
      }
    }
    await settled();
    await settled();
    expect(read).toHaveBeenCalledTimes(PROCESS_EVIDENCE_READS);
  });
});
