// ISTR-2-K3-POHRANA (decision (a) of c.7288707324): the day-addressed write
// and read of the production adapter S3EvidencePayloadStore, and the daily
// checkpoint (format v2) stored through it, over the local S3 of the VS-1
// stack on a real loopback socket. The CI has no MinIO; this local S3 is the
// contract test the adapter already runs against (local-s3.integration.test.ts).
// It derives the checksum from the file on every GET, so a record changed in
// the bucket cannot be told apart here; s3-day-addressed.test.ts covers that.
// Invented institution, key and records only.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createDailyCheckpointService,
  dailyCheckpointObjectHash,
  DAILY_ROOT_OBJECT_GROUP,
  decodeDailyCheckpoint,
  DailyRootError,
  type DailyRootSigner,
} from "../../server/evidence/daily-root/index.ts";
import {
  InstitutionRoutedPayloadStore,
  S3EvidencePayloadStore,
  S3SecretCredentials,
  STORAGE_IDENTITY_KEY,
} from "../../server/external/storage/index.ts";
import { localS3Server } from "./local-s3.ts";

const INSTITUTION = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const BUCKET = "ductus-evidence-demo-fakultet";
const REGION = "us-east-1";
const KEY_ID = `vs1${Math.random().toString(36).slice(2, 12)}`;
const SECRET = `s${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
const signal = new AbortController().signal;
const DAY = "2026-11-20";
const ORIGIN = "ductus.example/log";

/** An Ed25519 signer with a key made for the run, as the key port answers. */
function createFakeSigner(): DailyRootSigner {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const envelope = { algorithm: "Ed25519", keyId: "dnevni-test", keyVersion: "v1" } as const;
  return {
    sign: async (message) => ({
      ok: true,
      value: {
        ...envelope,
        signatureEncoding: "raw",
        signatureBase64Url: sign(null, message, privateKey).toString("base64url"),
      },
    }),
    publicVerificationKey: async () => ({
      ok: true,
      value: {
        ...envelope,
        encoding: "spki-der",
        keyBase64Url: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
      },
    }),
  };
}

/** Three invented log entries accepted on DAY. */
const entries = () =>
  [0, 1, 2].map((n) => ({
    receiptId: `receipt-${n}`,
    acceptedAt: new Date(Date.parse(`${DAY}T00:00:00.000Z`) + n * 60_000).toISOString(),
    digest: createHash("sha256").update(`izmisljena potvrda ${n}`).digest("hex"),
  }));

let root: string;
let endpoint: string;
let close: () => Promise<void>;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "vs1-s3-day-"));
  const server = localS3Server({
    root,
    bucket: BUCKET,
    region: REGION,
    accessKeyId: KEY_ID,
    secretAccessKey: SECRET,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => new Promise((resolve) => server.close(() => resolve()));
});

afterEach(async () => {
  await close();
  rmSync(root, { recursive: true, force: true });
});

function store() {
  return new S3EvidencePayloadStore({
    endpoint,
    region: REGION,
    bucket: BUCKET,
    storageDomain: "local-demo-fakultet",
    credentials: new S3SecretCredentials({ accessKeyId: KEY_ID, secretAccessKey: SECRET }),
    capability: {
      provider: "vs1-local-s3",
      endpoint,
      conditionalWrite: "verified",
      checksumEcho: "verified",
      verifiedOn: "2026-11-16",
      contractTest: "scripts-stack-local-s3.integration",
    },
    requestTimeoutMs: 5000,
    allowPlainHttpOnLoopback: true,
    warn: vi.fn(),
  });
}

const DAY_KEY = dailyCheckpointObjectHash(DAY);
const record = (text: string) => JSON.stringify({ day: DAY, zapis: text });
const at = (institutionId = INSTITUTION, dayKey = DAY_KEY) => ({
  institutionId,
  group: DAILY_ROOT_OBJECT_GROUP as typeof DAILY_ROOT_OBJECT_GROUP,
  dayKey,
});

describe("day-addressed records on the local S3 under the production adapter", () => {
  it("stores, reads back by its checksum, answers existing and refuses other bytes", async () => {
    const s3 = store();
    expect(await s3.readDayAddressed(at())).toEqual({ status: "not_found" });
    expect(await s3.putDayAddressed({ ...at(), canonicalPayload: record("prvi") })).toEqual({
      status: "stored",
      storageRef: `local-demo-fakultet:v2/${INSTITUTION}/evidence-daily-root/${DAY_KEY}.json`,
    });
    expect(await s3.putDayAddressed({ ...at(), canonicalPayload: record("prvi") })).toMatchObject({
      status: "existing",
    });
    expect(await s3.putDayAddressed({ ...at(), canonicalPayload: record("drugi") })).toEqual({
      status: "conflict",
    });
    const found = await s3.readDayAddressed(at());
    expect(found.status === "found" && new TextDecoder().decode(found.bytes)).toBe(record("prvi"));
    expect(await s3.readDayAddressed(at(OTHER))).toEqual({ status: "not_found" });
  });

  it("routes through the institution's verified domain only", async () => {
    mkdirSync(join(root, BUCKET), { recursive: true });
    writeFileSync(
      join(root, BUCKET, STORAGE_IDENTITY_KEY),
      JSON.stringify({ institutionId: INSTITUTION, region: REGION }),
    );
    const routed = new InstitutionRoutedPayloadStore(
      [{ label: "local-demo-fakultet", institutionId: INSTITUTION, store: store() }],
      vi.fn(),
    );
    expect(
      (await routed.putDayAddressed({ ...at(), canonicalPayload: record("prvi") })).status,
    ).toBe("stored");
    expect((await routed.readDayAddressed(at())).status).toBe("found");
    expect(await routed.putDayAddressed({ ...at(OTHER), canonicalPayload: record("x") })).toEqual({
      status: "unavailable",
      reason: "storage_unavailable",
    });
  });
});

describe("the daily checkpoint (format v2) stored on the local S3", () => {
  const service = (signer = createFakeSigner()) =>
    createDailyCheckpointService({
      institutionId: INSTITUTION,
      origin: ORIGIN,
      readEntries: async () => entries(),
      signer,
      store: store(),
    });

  it("is stored under its day key, and a second run of the slot finds it", async () => {
    const signer = createFakeSigner();
    const first = await service(signer).build(DAY, signal);
    expect(first.stored).toBe("stored");
    expect(first.storageRef).toBe(
      `local-demo-fakultet:v2/${INSTITUTION}/evidence-daily-root/${DAY_KEY}.json`,
    );
    const read = await store().readDayAddressed(at());
    expect(read.status === "found" && decodeDailyCheckpoint(read.bytes)).toEqual(first.record);

    // Same day and key: the same bytes, so the store answers existing.
    expect((await service(signer).build(DAY, signal)).stored).toBe("existing");
    // Another key gives another note: a different record for a stored day.
    await expect(service().build(DAY, signal)).rejects.toEqual(
      new DailyRootError("daily_root_conflict"),
    );
  });

  it("was refused as storage_invalid by the content-addressed write (the fault on main)", async () => {
    const s3 = store();
    expect(
      await s3.putImmutable({
        institutionId: INSTITUTION,
        evidencePackageId: DAILY_ROOT_OBJECT_GROUP,
        segmentHash: DAY_KEY,
        canonicalPayload: record("prvi"),
      }),
    ).toEqual({ status: "invalid" });
  });
});
