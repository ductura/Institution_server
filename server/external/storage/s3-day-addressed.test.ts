// ISTR-2-K3-POHRANA: the day-addressed write and read of the S3 adapter
// (decision (a) of c.7288707324), over an in-process S3 stand-in. Invented
// institutions and records only.
import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { MAX_EVIDENCE_SEGMENT_BYTES } from "../../domain/index.ts";

import { dayAddressedObjectKey } from "./day-addressed-key.ts";
import { S3EvidencePayloadStore } from "./s3-evidence-payload-store.ts";
import { S3SecretCredentials } from "./s3-signature.ts";

const INSTITUTION = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const GROUP = "evidence-daily-root" as const;
const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const base64Sha256 = (value: Uint8Array) => createHash("sha256").update(value).digest("base64");
/** As the daily checkpoint derives it: from format and day, never from the bytes. */
const DAY_KEY = sha256("ductura.evidence-daily-checkpoint.v2\n2026-11-20");
const RECORD = JSON.stringify({ day: "2026-11-20", format: "izmisljeni-zapis", note: "dan" });
const pathOf = (dayKey = DAY_KEY, institution = INSTITUTION) =>
  `/ductus-evidence/v2/${institution}/${GROUP}/${dayKey}.json`;

type Call = { method: string; path: string; headers: Headers };
type Stored = { bytes: Uint8Array; checksum: string | null };

/**
 * A conditional-create S3 stand-in that keeps the checksum of each write and
 * sends it back on a GET only when `x-amz-checksum-mode: ENABLED` is asked,
 * as S3 does. `hook` may answer a call before the store sees it.
 */
function fakeS3(hook?: (call: Call) => Response | null) {
  const objects = new Map<string, Stored>();
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: URL | string | Request, init?: RequestInit) => {
    const call = {
      method: init?.method ?? "GET",
      path: new URL(String(url)).pathname,
      headers: new Headers(init?.headers),
    };
    calls.push(call);
    const own = hook?.(call);
    if (own) return own;
    if (call.method === "GET") {
      const found = objects.get(call.path);
      if (!found) {
        return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
      }
      const headers: Record<string, string> = {};
      if (call.headers.get("x-amz-checksum-mode") === "ENABLED" && found.checksum !== null) {
        headers["x-amz-checksum-sha256"] = found.checksum;
      }
      return new Response(found.bytes.slice(), { status: 200, headers });
    }
    const body = init?.body as Uint8Array;
    const checksum = base64Sha256(body);
    if (call.headers.get("x-amz-checksum-sha256") !== checksum) {
      return new Response(null, { status: 400 });
    }
    if (call.headers.get("if-none-match") !== "*") return new Response(null, { status: 501 });
    if (objects.has(call.path)) return new Response(null, { status: 412 });
    objects.set(call.path, { bytes: body.slice(), checksum });
    return new Response(null, { status: 200, headers: { "x-amz-checksum-sha256": checksum } });
  });
  return { objects, calls, fetch };
}

function storeWith(fetch: typeof globalThis.fetch) {
  const endpoint = "http://127.0.0.1:9100";
  const warn = vi.fn();
  const store = new S3EvidencePayloadStore({
    endpoint,
    region: "eu-central-1",
    bucket: "ductus-evidence",
    storageDomain: "fak-a-eu-1",
    credentials: new S3SecretCredentials({
      accessKeyId: "fake-id",
      secretAccessKey: "fake-secret",
    }),
    requestTimeoutMs: 1_000,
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
    warn,
  });
  return { store, warn };
}

const put = (
  overrides: Partial<Parameters<S3EvidencePayloadStore["putDayAddressed"]>[0]> = {},
) => ({
  institutionId: INSTITUTION,
  group: GROUP,
  dayKey: DAY_KEY,
  canonicalPayload: RECORD,
  ...overrides,
});

describe("dayAddressedObjectKey", () => {
  it("is v2/<institution>/<group>/<dayKey>.json for the closed group only", () => {
    expect(
      dayAddressedObjectKey({ institutionId: INSTITUTION, group: GROUP, dayKey: DAY_KEY }),
    ).toEqual(["v2", INSTITUTION, GROUP, `${DAY_KEY}.json`]);
    for (const bad of [
      { group: "paket-izmisljeni-1" },
      { group: "Evidence-Daily-Root" },
      { group: "evidence-daily-root/../x" },
      { group: 7 },
      { dayKey: DAY_KEY.toUpperCase() },
      { dayKey: DAY_KEY.slice(1) },
      { dayKey: "2026-11-20" },
      { institutionId: INSTITUTION.toUpperCase() },
      { institutionId: "fakultet" },
    ]) {
      expect(
        dayAddressedObjectKey({
          institutionId: INSTITUTION,
          group: GROUP,
          dayKey: DAY_KEY,
          ...bad,
        }),
      ).toBeNull();
    }
  });
});

describe("S3EvidencePayloadStore.putDayAddressed", () => {
  it("stores bytes whose hash is not the key, which putImmutable refuses", async () => {
    const s3 = fakeS3();
    const { store } = storeWith(s3.fetch);
    expect(sha256(RECORD)).not.toBe(DAY_KEY);

    // The fault on main: the checkpoint's day key under the content-addressed write.
    expect(
      await store.putImmutable({
        institutionId: INSTITUTION,
        evidencePackageId: GROUP,
        segmentHash: DAY_KEY,
        canonicalPayload: RECORD,
      }),
    ).toEqual({ status: "invalid" });
    expect(s3.calls).toHaveLength(0);

    expect(await store.putDayAddressed(put())).toEqual({
      status: "stored",
      storageRef: `fak-a-eu-1:v2/${INSTITUTION}/${GROUP}/${DAY_KEY}.json`,
    });
    const [write, readBack] = s3.calls;
    expect(write?.method).toBe("PUT");
    expect(write?.path).toBe(pathOf());
    expect(write?.headers.get("if-none-match")).toBe("*");
    expect(write?.headers.get("x-amz-checksum-sha256")).toBe(
      base64Sha256(new TextEncoder().encode(RECORD)),
    );
    expect(readBack?.method).toBe("GET");
    expect(new TextDecoder().decode(s3.objects.get(pathOf())?.bytes)).toBe(RECORD);
  });

  it("answers existing for the same bytes and conflict for others, never overwriting", async () => {
    const s3 = fakeS3();
    const { store, warn } = storeWith(s3.fetch);
    expect((await store.putDayAddressed(put())).status).toBe("stored");
    expect(await store.putDayAddressed(put())).toMatchObject({ status: "existing" });
    expect(await store.putDayAddressed(put({ canonicalPayload: `${RECORD} ` }))).toEqual({
      status: "conflict",
    });
    expect(new TextDecoder().decode(s3.objects.get(pathOf())?.bytes)).toBe(RECORD);
    await new Promise((resolve) => setImmediate(resolve));
    expect(warn).toHaveBeenCalledWith("evidence payload conflict", {
      institutionId: INSTITUTION,
      evidencePackageId: GROUP,
      segmentHash: DAY_KEY,
    });
  });

  it("keeps two institutions apart under the same day key", async () => {
    const s3 = fakeS3();
    const { store } = storeWith(s3.fetch);
    expect((await store.putDayAddressed(put())).status).toBe("stored");
    expect(
      (await store.putDayAddressed(put({ institutionId: OTHER, canonicalPayload: "{}" }))).status,
    ).toBe("stored");
    expect([...s3.objects.keys()].sort()).toEqual([pathOf(), pathOf(DAY_KEY, OTHER)].sort());
  });

  it("refuses a key or payload outside the allowed forms without a request", async () => {
    const s3 = fakeS3();
    const { store } = storeWith(s3.fetch);
    for (const bad of [
      put({ group: "paket-izmisljeni-1" as typeof GROUP }),
      put({ dayKey: DAY_KEY.toUpperCase() }),
      put({ dayKey: "../x" }),
      put({ institutionId: "nije-ustanova" }),
      put({ canonicalPayload: "" }),
      put({ canonicalPayload: "x".repeat(MAX_EVIDENCE_SEGMENT_BYTES + 1) }),
      put({ canonicalPayload: 5 as unknown as string }),
    ]) {
      expect(await store.putDayAddressed(bad)).toEqual({ status: "invalid" });
    }
    expect(s3.calls).toHaveLength(0);
  });

  it("is not stored when the store echoes another checksum", async () => {
    const s3 = fakeS3((call) =>
      call.method === "PUT"
        ? new Response(null, {
            status: 200,
            headers: { "x-amz-checksum-sha256": base64Sha256(new Uint8Array([1])) },
          })
        : null,
    );
    const { store } = storeWith(s3.fetch);
    expect(await store.putDayAddressed(put())).toEqual({
      status: "unavailable",
      reason: "storage_write_unverified",
    });
  });
});

describe("S3EvidencePayloadStore.readDayAddressed", () => {
  const read = (overrides: Record<string, unknown> = {}) =>
    ({ institutionId: INSTITUTION, group: GROUP, dayKey: DAY_KEY, ...overrides }) as {
      institutionId: string;
      group: typeof GROUP;
      dayKey: string;
    };

  it("finds the bytes as stored, asking for the checksum in a signed header", async () => {
    const s3 = fakeS3();
    const { store } = storeWith(s3.fetch);
    await store.putDayAddressed(put());
    s3.calls.length = 0;
    const found = await store.readDayAddressed(read());
    expect(found.status).toBe("found");
    expect(found.status === "found" && new TextDecoder().decode(found.bytes)).toBe(RECORD);
    const [get] = s3.calls;
    expect(get?.method).toBe("GET");
    expect(get?.path).toBe(pathOf());
    expect(get?.headers.get("x-amz-checksum-mode")).toBe("ENABLED");
    expect(get?.headers.get("authorization")).toMatch(/SignedHeaders=[^,]*x-amz-checksum-mode/);
  });

  it("is not_found only on NoSuchKey, and another institution's record is not there", async () => {
    const s3 = fakeS3();
    const { store } = storeWith(s3.fetch);
    await store.putDayAddressed(put());
    expect(await store.readDayAddressed(read({ institutionId: OTHER }))).toEqual({
      status: "not_found",
    });
    const bare = fakeS3((call) =>
      call.method === "GET" ? new Response(null, { status: 404 }) : null,
    );
    expect(await storeWith(bare.fetch).store.readDayAddressed(read())).toEqual({
      status: "unavailable",
      reason: "storage_get_status_404",
    });
  });

  it("is unavailable when the store keeps no checksum or bytes of another hash", async () => {
    const plain = fakeS3((call) =>
      call.method === "GET" ? new Response(RECORD, { status: 200 }) : null,
    );
    expect(await storeWith(plain.fetch).store.readDayAddressed(read())).toEqual({
      status: "unavailable",
      reason: "storage_checksum_missing",
    });

    const unreadable = fakeS3((call) =>
      call.method === "GET"
        ? new Response(RECORD, { status: 200, headers: { "x-amz-checksum-sha256": "abc-2" } })
        : null,
    );
    expect(await storeWith(unreadable.fetch).store.readDayAddressed(read())).toEqual({
      status: "unavailable",
      reason: "storage_checksum_unreadable",
    });

    const tampered = fakeS3((call) =>
      call.method === "GET"
        ? new Response(`${RECORD} `, {
            status: 200,
            headers: { "x-amz-checksum-sha256": base64Sha256(new TextEncoder().encode(RECORD)) },
          })
        : null,
    );
    const { store, warn } = storeWith(tampered.fetch);
    expect(await store.readDayAddressed(read())).toEqual({
      status: "unavailable",
      reason: "storage_object_corrupt",
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(warn).toHaveBeenCalledWith("evidence payload corrupt", {
      institutionId: INSTITUTION,
      evidencePackageId: GROUP,
      segmentHash: DAY_KEY,
    });
  });

  it("refuses a key outside the allowed forms without a request", async () => {
    const s3 = fakeS3();
    const { store } = storeWith(s3.fetch);
    for (const bad of [
      read({ group: "paket-izmisljeni-1" }),
      read({ dayKey: "2026-11-20" }),
      read({ institutionId: "nije-ustanova" }),
    ]) {
      expect(await store.readDayAddressed(bad)).toEqual({
        status: "unavailable",
        reason: "storage_request_invalid",
      });
    }
    expect(s3.calls).toHaveLength(0);
  });

  it("is unavailable on another status or a failed request", async () => {
    const failing = fakeS3((call) =>
      call.method === "GET" ? new Response(null, { status: 500 }) : null,
    );
    expect(await storeWith(failing.fetch).store.readDayAddressed(read())).toEqual({
      status: "unavailable",
      reason: "storage_get_status_500",
    });
    const thrown = vi.fn(async () => {
      throw new Error("mreža");
    });
    expect(await storeWith(thrown).store.readDayAddressed(read())).toEqual({
      status: "unavailable",
      reason: "storage_request_failed",
    });
  });
});
