// SRV-PUSH over the migrated database: Ana subscribes through the web's port (the session's
// actor, ductus_app), a teacher's comment notification for her queues a delivery, the worker
// (ductus_worker) sends it and the browser key decrypts a payload that names the category and
// the notification only. A switch turned off queues nothing; a push service's 410 drops the
// subscription; another account cannot withdraw Ana's. Fixture people only
// (db/main/tests/fixtures/institution.inc); endpoints and keys are invented for the test.
// Every test runs in one transaction that is rolled back.
import { createDecipheriv, createECDH, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  createPushQueue,
  createPushStore,
  parseVapidKeys,
  type PushQueuePool,
  type WithActor,
} from "../../database/index.ts";
import { createPushWorker } from "../../worker/index.ts";

import { createPushDeliver, type PushSend } from "./index.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../db/main/tests/fixtures/${name}`, import.meta.url), "utf8");
const ANA = "D".repeat(43);
const DORA = "E".repeat(43);
const ANA_ID = "00000000-0000-4000-8000-000000000104";
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const ENDPOINT = "https://updates.push.services.mozilla.com/wpush/v2/demo-ana";

let db: TestDatabase | undefined;
afterEach(async () => {
  await db?.close();
  db = undefined;
});

function keyPair() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return ecdh;
}

/** RFC 8291 decryption, as the browser does it (test only). */
function decrypt(body: Uint8Array, browser: ReturnType<typeof keyPair>, auth: Buffer): string {
  const bytes = Buffer.from(body);
  const salt = bytes.subarray(0, 16);
  const keyLength = bytes[20]!;
  const serverPublic = bytes.subarray(21, 21 + keyLength);
  const sealed = bytes.subarray(21 + keyLength);
  const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();
  const secret = browser.computeSecret(serverPublic);
  const info = Buffer.concat([
    Buffer.from("WebPush: info\0", "latin1"),
    browser.getPublicKey(),
    serverPublic,
  ]);
  const ikm = hmac(hmac(auth, secret), Buffer.concat([info, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "latin1")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "latin1")).subarray(0, 12);
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([
    decipher.update(sealed.subarray(0, sealed.length - 16)),
    decipher.final(),
  ]);
  return plain.subarray(0, plain.lastIndexOf(2)).toString("utf8");
}

async function start() {
  db = await createTestDatabase("main", { authority: true });
  const base = db;
  await base.exec(fixture("institution.inc"));
  const withActor: WithActor = async (sessionToken, run) => {
    await base.query("SELECT set_config('app.session_token', $1, true)", [sessionToken]);
    await base.exec("SET LOCAL ROLE ductus_app");
    try {
      return await run({
        async query<Row>(text: string, values?: readonly unknown[]) {
          const { rows } = await base.query<Row>(text, [...(values ?? [])]);
          return { rows, rowCount: rows.length };
        },
      });
    } finally {
      await base.exec("RESET ROLE");
    }
  };
  const pool = {
    async query(text: string, values?: unknown[]) {
      await base.exec("SET LOCAL ROLE ductus_worker");
      try {
        return await base.query(text, values);
      } finally {
        await base.exec("RESET ROLE");
      }
    },
  } as unknown as PushQueuePool;
  /** A teacher's comment notification for Ana, as the comment trigger writes it. */
  const notify = async (kind = "comment_posted") => {
    const { rows } = await base.query<{ id: string }>(
      `INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
       VALUES ($1, $2, $3, $3 || ':' || gen_random_uuid(), $4) RETURNING id`,
      [FAK_A, ANA_ID, kind, Z1],
    );
    return rows[0]!.id;
  };
  return { store: createPushStore(withActor), queue: createPushQueue(pool), notify, base };
}

function vapid() {
  const server = keyPair();
  const parsed = parseVapidKeys({
    publicKey: server.getPublicKey().toString("base64url"),
    // getPrivateKey() drops leading zero bytes; a P-256 scalar is always 32 bytes.
    privateKey: Buffer.concat([Buffer.alloc(32), server.getPrivateKey()])
      .subarray(-32)
      .toString("base64url"),
    subject: "mailto:push@ductura.invalid",
  });
  if (!parsed.ok) throw new Error("test keys");
  return parsed.keys;
}

it("sends a teacher's comment to Ana's browser, encrypted, naming the notification only", async () => {
  const { store, queue, notify } = await start();
  const browser = keyPair();
  const auth = Buffer.alloc(16, 5);
  expect(
    await store.subscribe(ANA, {
      endpoint: ENDPOINT,
      p256dh: browser.getPublicKey().toString("base64url"),
      auth: auth.toString("base64url"),
    }),
  ).toEqual({ status: "ok" });
  const notificationId = await notify();
  // A kind that is not pushed queues nothing.
  await notify("submission_recorded");

  const sent: Parameters<PushSend>[] = [];
  const send: PushSend = async (...call) => {
    sent.push(call);
    return 201;
  };
  const worker = createPushWorker({
    queue,
    deliver: createPushDeliver({ keys: vapid(), send }),
    log: () => undefined,
  });
  expect(await worker.runPass()).toEqual({ reminders: 0, sent: 1, retry: 0, gone: 0, failed: 0 });
  expect(sent).toHaveLength(1);
  const [endpoint, headers, body] = sent[0]!;
  expect(endpoint).toBe(ENDPOINT);
  expect(headers["Authorization"]).toMatch(/^vapid t=/u);
  expect(JSON.parse(decrypt(body, browser, auth))).toEqual({
    v: 1,
    category: "mentor_comment",
    notificationId,
  });
  // Sent once: the next pass finds nothing.
  expect(await worker.runPass()).toEqual({ reminders: 0, sent: 0, retry: 0, gone: 0, failed: 0 });
});

it("queues nothing for a switch turned off, and a 410 drops the subscription", async () => {
  const { store, queue, notify, base } = await start();
  const browser = keyPair();
  const subscription = {
    endpoint: ENDPOINT,
    p256dh: browser.getPublicKey().toString("base64url"),
    auth: Buffer.alloc(16, 6).toString("base64url"),
  };
  await store.subscribe(ANA, subscription);
  expect(
    await store.setPreferences(ANA, { revision: true, deadline: true, mentorComment: false }),
  ).toEqual({
    status: "ok",
    preferences: { revision: true, deadline: true, mentorComment: false },
  });
  await notify("comment_posted");
  expect(await queue.claim(10)).toEqual([]);

  await notify("returned_for_revision");
  const worker = createPushWorker({
    queue,
    deliver: createPushDeliver({ keys: vapid(), send: async () => 410 }),
    log: () => undefined,
  });
  expect(await worker.runPass()).toEqual({ reminders: 0, sent: 0, retry: 0, gone: 1, failed: 0 });
  const { rows } = await base.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM institution.push_subscription",
  );
  expect(rows[0]?.n).toBe(0);
});

it("another account cannot withdraw Ana's subscription, and a refused endpoint is invalid_input", async () => {
  const { store, base } = await start();
  const subscription = {
    endpoint: ENDPOINT,
    p256dh: keyPair().getPublicKey().toString("base64url"),
    auth: Buffer.alloc(16, 7).toString("base64url"),
  };
  await store.subscribe(ANA, subscription);
  expect(await store.unsubscribe(DORA, ENDPOINT)).toEqual({ status: "ok" });
  const count = async () =>
    (
      await base.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM institution.push_subscription",
      )
    ).rows[0]?.n;
  expect(await count()).toBe(1);
  expect(await store.unsubscribe(ANA, ENDPOINT)).toEqual({ status: "ok" });
  expect(await count()).toBe(0);
  // Last: the refusal ends the test's one transaction.
  expect(
    await store.subscribe(ANA, { ...subscription, endpoint: "https://evil.invalid/push" }),
  ).toEqual({ status: "invalid_input" });
});

it("a session that matches no account is unauthorized", async () => {
  const { store } = await start();
  const subscription = {
    endpoint: ENDPOINT,
    p256dh: keyPair().getPublicKey().toString("base64url"),
    auth: Buffer.alloc(16, 8).toString("base64url"),
  };
  expect(await store.subscribe("Z".repeat(43), subscription)).toEqual({ status: "unauthorized" });
});
