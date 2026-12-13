import { createECDH } from "node:crypto";

import { describe, expect, it } from "vitest";

import { parseVapidKeys, type PushDelivery } from "../../database/index.ts";

import { createPushDeliver, type PushSend } from "./deliver.ts";

// Invented key material, made for this test only.
function pair() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  // getPrivateKey() drops leading zero bytes; a P-256 scalar is always 32 bytes.
  const privateKey = Buffer.concat([Buffer.alloc(32), ecdh.getPrivateKey()]).subarray(-32);
  return { privateKey, publicKey: ecdh.getPublicKey() };
}
const server = pair();
const parsed = parseVapidKeys({
  publicKey: server.publicKey.toString("base64url"),
  privateKey: server.privateKey.toString("base64url"),
  subject: "mailto:push@ductura.invalid",
});
if (!parsed.ok) throw new Error("test keys");
const keys = parsed.keys;

const DELIVERY: PushDelivery = {
  deliveryId: "00000000-0000-4000-8000-000000000001",
  endpoint: "https://fcm.googleapis.com/fcm/send/demo-1",
  p256dh: pair().publicKey.toString("base64url"),
  auth: Buffer.alloc(16, 9).toString("base64url"),
  category: "mentor_comment",
  notificationId: "11111111-1111-4111-8111-111111111111",
  attempts: 1,
};

function recording(status: number | "no_answer") {
  const calls: Parameters<PushSend>[] = [];
  const send: PushSend = async (...call) => {
    calls.push(call);
    return status;
  };
  return { send, calls };
}

describe("push of one delivery", () => {
  it("posts the encrypted, signed payload to the subscription's endpoint", async () => {
    const { send, calls } = recording(201);
    const now = new Date("2026-12-13T08:00:00.000Z");
    expect(await createPushDeliver({ keys, send, now: () => now })(DELIVERY)).toBe("sent");
    expect(calls).toHaveLength(1);
    const [endpoint, headers, body] = calls[0]!;
    expect(endpoint).toBe(DELIVERY.endpoint);
    expect(headers["Content-Encoding"]).toBe("aes128gcm");
    expect(headers["Content-Type"]).toBe("application/octet-stream");
    expect(headers["TTL"]).toBe("86400");
    expect(headers["Urgency"]).toBe("normal");
    const authorization = headers["Authorization"] ?? "";
    expect(authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=B[\w-]{86}$/u);
    const claims = JSON.parse(
      Buffer.from(authorization.split(".")[1]!, "base64url").toString("utf8"),
    ) as { aud: string; exp: number; sub: string };
    expect(claims).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: now.getTime() / 1000 + 12 * 3600,
      sub: "mailto:push@ductura.invalid",
    });
    // Encrypted: the notification id never travels in the clear.
    expect(Buffer.from(body).toString("latin1")).not.toContain("11111111-1111");
    expect(body.length).toBeGreaterThan(86 + 16);
  });

  it("a deadline is urgent", async () => {
    const { send, calls } = recording(201);
    await createPushDeliver({ keys, send })({ ...DELIVERY, category: "deadline" });
    expect(calls[0]?.[1]["Urgency"]).toBe("high");
  });

  it("maps the push service's answer to an outcome", async () => {
    const outcomes: [number | "no_answer", string][] = [
      [201, "sent"],
      [404, "gone"],
      [410, "gone"],
      [429, "retry"],
      [503, "retry"],
      ["no_answer", "retry"],
      [400, "failed"],
      [403, "failed"],
      [413, "failed"],
    ];
    for (const [status, outcome] of outcomes)
      expect(await createPushDeliver({ keys, send: recording(status).send })(DELIVERY)).toBe(
        outcome,
      );
  });

  it("keys stored for the subscription that cannot be used are failed, with no request", async () => {
    const { send, calls } = recording(201);
    const deliver = createPushDeliver({ keys, send });
    expect(await deliver({ ...DELIVERY, p256dh: `B${"A".repeat(86)}` })).toBe("failed");
    expect(await deliver({ ...DELIVERY, notificationId: "NOT-A-UUID" })).toBe("failed");
    expect(calls).toEqual([]);
  });
});
