// POG-BACKUP-S3: the offsite configuration and the SigV4 signer. The upload
// against an S3 over HTTP is scripts/operations/backup/offsite.integration.test.ts.
import { createHash, createHmac, type Hash, type Hmac } from "node:crypto";
import { inspect } from "node:util";

import { SignatureV4 } from "@smithy/signature-v4";
import { describe, expect, it } from "vitest";

import { BACKUP_ERROR_CODES } from "./age-encryptor.ts";
import { S3_OFFSITE_ENV, S3_RETENTION_OFF, s3OffsiteFromEnv, signS3Request } from "./s3-offsite.ts";

const SECRET = "invented-secret/Key+0123456789";
const FULL = {
  [S3_OFFSITE_ENV.endpoint]: "https://s3.eu-central-1.example.invalid",
  [S3_OFFSITE_ENV.bucket]: "ductura-kopije",
  [S3_OFFSITE_ENV.region]: "eu-central-1",
  [S3_OFFSITE_ENV.accessKeyId]: "INVENTEDKEYID0001",
  [S3_OFFSITE_ENV.secretAccessKey]: SECRET,
};

describe("s3OffsiteFromEnv", () => {
  it("is off when no variable is set, also when they are empty", () => {
    expect(s3OffsiteFromEnv({})).toEqual({ state: "off" });
    const empty = Object.fromEntries(Object.values(S3_OFFSITE_ENV).map((name) => [name, ""]));
    expect(s3OffsiteFromEnv(empty)).toEqual({ state: "off" });
  });

  it("reads a full configuration with the default prefix and retention", () => {
    const config = s3OffsiteFromEnv(FULL);
    expect(config.state).toBe("on");
    if (config.state !== "on") return;
    expect(config.destination.endpoint.href).toBe("https://s3.eu-central-1.example.invalid/");
    expect(config.destination.bucket).toBe("ductura-kopije");
    expect(config.destination.region).toBe("eu-central-1");
    expect(config.destination.prefix).toBe("ductura");
    expect(config.destination.retentionDays).toBe(30);
    const custom = s3OffsiteFromEnv({
      ...FULL,
      [S3_OFFSITE_ENV.prefix]: "pilot-fpzg",
      [S3_OFFSITE_ENV.retentionDays]: "90",
    });
    expect(custom.state === "on" && custom.destination.prefix).toBe("pilot-fpzg");
    expect(custom.state === "on" && custom.destination.retentionDays).toBe(90);
  });

  it("reads retention off, the bucket's own rule, only as the exact word (POGON-BACKUP-RASPORED)", () => {
    const off = s3OffsiteFromEnv({ ...FULL, [S3_OFFSITE_ENV.retentionDays]: S3_RETENTION_OFF });
    expect(S3_RETENTION_OFF).toBe("off");
    expect(off.state === "on" && off.destination.retentionDays).toBe("off");
    for (const text of ["OFF", " off", "off ", "none", "false", "-1"]) {
      expect(s3OffsiteFromEnv({ ...FULL, [S3_OFFSITE_ENV.retentionDays]: text })).toEqual({
        state: "invalid",
        variables: [S3_OFFSITE_ENV.retentionDays],
      });
    }
  });

  it("never shows the keys when the destination is printed or serialised", () => {
    const config = s3OffsiteFromEnv(FULL);
    if (config.state !== "on") throw new Error("expected on");
    for (const shown of [
      inspect(config, { showHidden: true, depth: 5, getters: true }),
      JSON.stringify(config),
      String(config.destination),
      JSON.stringify({ ...config.destination }),
    ]) {
      expect(shown).not.toContain(SECRET);
      expect(shown).not.toContain("INVENTEDKEYID0001");
    }
  });

  it.each([
    [
      "a partial configuration",
      { [S3_OFFSITE_ENV.bucket]: "ductura-kopije" },
      [
        S3_OFFSITE_ENV.endpoint,
        S3_OFFSITE_ENV.region,
        S3_OFFSITE_ENV.accessKeyId,
        S3_OFFSITE_ENV.secretAccessKey,
      ],
    ],
    [
      "only a retention",
      { [S3_OFFSITE_ENV.retentionDays]: "30" },
      [
        S3_OFFSITE_ENV.endpoint,
        S3_OFFSITE_ENV.bucket,
        S3_OFFSITE_ENV.region,
        S3_OFFSITE_ENV.accessKeyId,
        S3_OFFSITE_ENV.secretAccessKey,
      ],
    ],
    [
      "plain http to another host",
      { ...FULL, [S3_OFFSITE_ENV.endpoint]: "http://s3.example.invalid" },
      [S3_OFFSITE_ENV.endpoint],
    ],
    [
      "an endpoint with a path",
      { ...FULL, [S3_OFFSITE_ENV.endpoint]: "https://s3.example.invalid/bucket" },
      [S3_OFFSITE_ENV.endpoint],
    ],
    [
      "an endpoint with credentials",
      { ...FULL, [S3_OFFSITE_ENV.endpoint]: "https://u:p@s3.example.invalid" },
      [S3_OFFSITE_ENV.endpoint],
    ],
    [
      "an endpoint with a query",
      { ...FULL, [S3_OFFSITE_ENV.endpoint]: "https://s3.example.invalid/?x=1" },
      [S3_OFFSITE_ENV.endpoint],
    ],
    [
      "not a URL",
      { ...FULL, [S3_OFFSITE_ENV.endpoint]: "s3.example.invalid" },
      [S3_OFFSITE_ENV.endpoint],
    ],
    ["a bucket with a slash", { ...FULL, [S3_OFFSITE_ENV.bucket]: "a/b" }, [S3_OFFSITE_ENV.bucket]],
    [
      "a bucket with two dots",
      { ...FULL, [S3_OFFSITE_ENV.bucket]: "a..b" },
      [S3_OFFSITE_ENV.bucket],
    ],
    [
      "an upper-case bucket",
      { ...FULL, [S3_OFFSITE_ENV.bucket]: "Kopije" },
      [S3_OFFSITE_ENV.bucket],
    ],
    [
      "a region with a space",
      { ...FULL, [S3_OFFSITE_ENV.region]: "eu central" },
      [S3_OFFSITE_ENV.region],
    ],
    [
      "a key id with a slash",
      { ...FULL, [S3_OFFSITE_ENV.accessKeyId]: "a/b" },
      [S3_OFFSITE_ENV.accessKeyId],
    ],
    [
      "a secret with a line break",
      { ...FULL, [S3_OFFSITE_ENV.secretAccessKey]: "abc\n" },
      [S3_OFFSITE_ENV.secretAccessKey],
    ],
    ["a prefix with a slash", { ...FULL, [S3_OFFSITE_ENV.prefix]: "a/b" }, [S3_OFFSITE_ENV.prefix]],
    [
      "a retention of 0",
      { ...FULL, [S3_OFFSITE_ENV.retentionDays]: "0" },
      [S3_OFFSITE_ENV.retentionDays],
    ],
    [
      "a retention over the maximum",
      { ...FULL, [S3_OFFSITE_ENV.retentionDays]: "3651" },
      [S3_OFFSITE_ENV.retentionDays],
    ],
    [
      "a retention with a unit",
      { ...FULL, [S3_OFFSITE_ENV.retentionDays]: "7d" },
      [S3_OFFSITE_ENV.retentionDays],
    ],
  ])("refuses %s and names only the variables", (_, env, variables) => {
    const config = s3OffsiteFromEnv(env);
    expect(config).toEqual({ state: "invalid", variables });
    expect(JSON.stringify(config)).not.toContain(SECRET);
  });

  it("allows plain http only to this machine, for the test S3", () => {
    for (const endpoint of [
      "http://127.0.0.1:9000",
      "http://localhost:9000",
      "http://[::1]:9000",
    ]) {
      expect(s3OffsiteFromEnv({ ...FULL, [S3_OFFSITE_ENV.endpoint]: endpoint }).state).toBe("on");
    }
  });

  it("has closed error codes for each offsite step", () => {
    expect(BACKUP_ERROR_CODES).toEqual(
      expect.arrayContaining([
        "s3_config_invalid",
        "s3_object_too_large",
        "s3_upload_failed",
        "s3_verify_failed",
        "s3_retention_failed",
      ]),
    );
  });
});

type SourceData = string | ArrayBuffer | ArrayBufferView;
const bytes = (data: SourceData): string | Uint8Array =>
  typeof data === "string"
    ? data
    : data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

class NodeSha256 {
  private readonly hash: Hash | Hmac;
  constructor(secret?: SourceData) {
    this.hash = secret === undefined ? createHash("sha256") : createHmac("sha256", bytes(secret));
  }
  update(data: SourceData): void {
    this.hash.update(bytes(data));
  }
  digest(): Promise<Uint8Array> {
    return Promise.resolve(new Uint8Array(this.hash.digest()));
  }
}

const EMPTY = createHash("sha256").digest("hex");

describe("signS3Request", () => {
  // AWS documentation, "Signature Calculations for the Authorization Header":
  // GET Bucket (List Objects) example, with the documented example keys.
  it("matches the published ListObjects example of AWS", () => {
    const signed = signS3Request({
      method: "GET",
      endpoint: new URL("https://examplebucket.s3.amazonaws.com"),
      path: "/",
      query: { "max-keys": "2", prefix: "J" },
      payloadSha256: EMPTY,
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      now: new Date("2013-05-24T00:00:00Z"),
    });
    expect(signed.url).toBe("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J");
    expect(signed.headers.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
        "SignedHeaders=host;x-amz-content-sha256;x-amz-date, " +
        "Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
    );
  });

  it.each([
    ["PUT", "/ductura-kopije/ductura/ductura-backup-20261129T031500Z/main.dump.age", {}],
    ["DELETE", "/ductura-kopije/ductura/ductura-backup-20261129T031500Z/manifest.json", {}],
    ["GET", "/ductura-kopije", { "list-type": "2", prefix: "ductura/", delimiter: "/" }],
    [
      "GET",
      "/ductura-kopije",
      { "list-type": "2", prefix: "a b", "continuation-token": "&p2=+/*'()!~" },
    ],
  ] as const)("signs %s %s exactly as @smithy/signature-v4", async (method, path, query) => {
    const endpoint = new URL("http://127.0.0.1:9000");
    const payload = createHash("sha256").update(path).digest("hex");
    const now = new Date("2026-11-29T03:15:07Z");
    const keys = { accessKeyId: "INVENTEDKEYID0001", secretAccessKey: SECRET };
    const signed = signS3Request({
      method,
      endpoint,
      path,
      query,
      payloadSha256: payload,
      region: "eu-central-1",
      ...keys,
      now,
    });
    expect(new URL(signed.url).pathname).toBe(path);
    expect(Object.fromEntries(new URL(signed.url).searchParams)).toEqual(query);
    const reference = await new SignatureV4({
      credentials: keys,
      region: "eu-central-1",
      service: "s3",
      sha256: NodeSha256,
      uriEscapePath: false,
      applyChecksum: false,
    }).sign(
      {
        method,
        protocol: "http:",
        hostname: "127.0.0.1",
        port: 9000,
        path,
        query: { ...query },
        headers: {
          host: "127.0.0.1:9000",
          "x-amz-content-sha256": payload,
          "x-amz-date": signed.headers["x-amz-date"] ?? "",
        },
      },
      { signingDate: now },
    );
    expect(signed.headers.authorization).toBe(reference.headers["authorization"]);
  });
});
