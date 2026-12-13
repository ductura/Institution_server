// The push routes (SRV-PUSH) on a real server with an in-memory store: the switch and the VAPID
// configuration, the subscription check (the list of push services, the keys), the 204 answers,
// the switches, the session refusals and the mutation guard. All values are invented.
import { createECDH } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import type { PushPreferences, PushStore, PushSubscriptionKeys } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createPushRoutes, pushConfigOf, type PushConfig } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const OTHER = "B".repeat(43);
const ENDED = "C".repeat(43);

function pair() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  // getPrivateKey() drops leading zero bytes; a P-256 scalar is always 32 bytes.
  const privateKey = Buffer.concat([Buffer.alloc(32), ecdh.getPrivateKey()]).subarray(-32);
  return { privateKey, publicKey: ecdh.getPublicKey() };
}
const server = pair();
const VAPID_ENV = {
  ["PUSH_VAPID_PUBLIC_KEY"]: server.publicKey.toString("base64url"),
  ["PUSH_VAPID_PRIVATE_KEY"]: server.privateKey.toString("base64url"),
  ["PUSH_VAPID_SUBJECT"]: "mailto:push@ductura.invalid",
};
const P256DH = pair().publicKey.toString("base64url");
const AUTH = Buffer.alloc(16, 3).toString("base64url");
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/demo-push-1";

const actors = {
  currentActor: async (token: string) =>
    token === ENDED
      ? { userId: null, institutionId: null }
      : { userId: `demo-${token[0]}`, institutionId: "demo-fakultet" },
  currentActorWithInstitution: async (token: string) => ({
    ...(await actors.currentActor(token)),
    institutionSlug: "demo-fakultet",
  }),
};

/** The store the database would be: per token, the endpoints and the switches. */
function memoryStore() {
  const subscriptions = new Map<string, PushSubscriptionKeys & { owner: string }>();
  const preferences = new Map<string, PushPreferences>();
  const ALL_ON = { revision: true, deadline: true, mentorComment: true };
  const store: PushStore = {
    async subscribe(token, subscription) {
      subscriptions.set(subscription.endpoint, { ...subscription, owner: token });
      return { status: "ok" };
    },
    async unsubscribe(token, endpoint) {
      if (subscriptions.get(endpoint)?.owner === token) subscriptions.delete(endpoint);
      return { status: "ok" };
    },
    async preferences(token) {
      return { status: "ok", preferences: preferences.get(token) ?? ALL_ON };
    },
    async setPreferences(token, value) {
      preferences.set(token, value);
      return { status: "ok", preferences: value };
    },
  };
  return { store, subscriptions };
}

let running: Running | undefined;
let memory: ReturnType<typeof memoryStore>;

async function start(config: PushConfig) {
  memory = memoryStore();
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createPushRoutes(memory.store, actors, config),
  });
}
const on = () => pushConfigOf(VAPID_ENV, true);

afterEach(async () => {
  await running?.close();
  running = undefined;
});

const url = (path: string) => `http://127.0.0.1:${running!.port}/api/v1${path}`;
const cookieOf = (token: string) => ({ cookie: `__Host-ductus_session=${token}` });
const send = (method: string, path: string, body: unknown, token = TOKEN, origin = ORIGIN) =>
  fetch(url(path), {
    method,
    headers: { origin, "content-type": "application/json", ...cookieOf(token) },
    body: JSON.stringify(body),
  });
const get = (path: string, token = TOKEN) => fetch(url(path), { headers: cookieOf(token) });
const code = async (response: Response) => [
  response.status,
  ((await response.json()) as { code: string }).code,
];
const subscription = (endpoint = ENDPOINT, keys: object = { p256dh: P256DH, auth: AUTH }) => ({
  endpoint,
  keys,
  expirationTime: null,
});

describe("push configuration", () => {
  it("is off with the switch off, whatever the environment holds", () => {
    expect(pushConfigOf(VAPID_ENV, false)).toEqual({ enabled: false, problems: [] });
    expect(pushConfigOf(VAPID_ENV)).toEqual({ enabled: false, problems: [] });
  });

  it("with the switch on, names a missing or bad variable and never its value", () => {
    const bad = pushConfigOf({ ...VAPID_ENV, ["PUSH_VAPID_PRIVATE_KEY"]: "not-a-key" }, true);
    expect(bad.enabled).toBe(false);
    const text = JSON.stringify(bad);
    expect(text).toContain("PUSH_VAPID_PRIVATE_KEY");
    expect(text).not.toContain("not-a-key");
    expect(pushConfigOf({}, true).enabled).toBe(false);
    expect(on().enabled).toBe(true);
  });
});

describe("push routes while off", () => {
  it("status says off, a subscription is 503 push_disabled, withdrawing and the switches work", async () => {
    await start({ enabled: false, problems: [] });
    const status = await get("/push");
    expect(status.status).toBe(200);
    expect(status.headers.get("cache-control")).toBe("no-store");
    expect(await status.json()).toEqual({ enabled: false, applicationServerKey: null });
    expect(await code(await send("PUT", "/push/subscription", subscription()))).toEqual([
      503,
      "push_disabled",
    ]);
    expect(memory.subscriptions.size).toBe(0);
    expect((await send("DELETE", "/push/subscription", { endpoint: ENDPOINT })).status).toBe(204);
    expect(await (await get("/push/preferences")).json()).toEqual({
      revision: true,
      deadline: true,
      mentorComment: true,
    });
  });
});

describe("push routes while on", () => {
  it("answers the public key only, never the private one", async () => {
    await start(on());
    const body = await (await get("/push")).text();
    expect(JSON.parse(body)).toEqual({
      enabled: true,
      applicationServerKey: VAPID_ENV.PUSH_VAPID_PUBLIC_KEY,
    });
    expect(body).not.toContain(VAPID_ENV.PUSH_VAPID_PRIVATE_KEY);
  });

  it("subscribes a listed push service with 204 and stores the normalized endpoint", async () => {
    await start(on());
    const answer = await send(
      "PUT",
      "/push/subscription",
      subscription("https://FCM.googleapis.com/fcm/send/demo-push-1"),
    );
    expect(answer.status).toBe(204);
    expect(await answer.text()).toBe("");
    expect([...memory.subscriptions.values()]).toEqual([
      { endpoint: ENDPOINT, p256dh: P256DH, auth: AUTH, owner: TOKEN },
    ]);
  });

  it("refuses an endpoint off the list of push services and bad keys with 422", async () => {
    await start(on());
    for (const endpoint of [
      "https://evil.invalid/fcm/send/x",
      "https://fcm.googleapis.com.evil.invalid/x",
      "https://user@fcm.googleapis.com/x",
      "https://fcm.googleapis.com:8443/x",
      "https://127.0.0.1/x",
      "http://fcm.googleapis.com/x",
    ])
      expect(await code(await send("PUT", "/push/subscription", subscription(endpoint)))).toEqual([
        422,
        "invalid_input",
      ]);
    // Right length, not a point of the curve.
    const notAPoint = { p256dh: `B${"A".repeat(86)}`, auth: AUTH };
    expect(
      await code(await send("PUT", "/push/subscription", subscription(ENDPOINT, notAPoint))),
    ).toEqual([422, "invalid_input"]);
    expect(
      await code(await send("PUT", "/push/subscription", { ...subscription(), extra: "x" })),
    ).toEqual([422, "invalid_input"]);
    expect(memory.subscriptions.size).toBe(0);
  });

  it("withdraws only the caller's own subscription, 204 either way", async () => {
    await start(on());
    expect((await send("PUT", "/push/subscription", subscription())).status).toBe(204);
    expect((await send("DELETE", "/push/subscription", { endpoint: ENDPOINT }, OTHER)).status).toBe(
      204,
    );
    expect(memory.subscriptions.size).toBe(1);
    expect((await send("DELETE", "/push/subscription", { endpoint: ENDPOINT })).status).toBe(204);
    expect(memory.subscriptions.size).toBe(0);
  });

  it("replaces the switches and refuses a partial body", async () => {
    await start(on());
    const off = { revision: false, deadline: true, mentorComment: false };
    const put = await send("PUT", "/push/preferences", off);
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual(off);
    expect(await (await get("/push/preferences")).json()).toEqual(off);
    expect(await (await get("/push/preferences", OTHER)).json()).toEqual({
      revision: true,
      deadline: true,
      mentorComment: true,
    });
    expect(
      await code(await send("PUT", "/push/preferences", { revision: false, deadline: true })),
    ).toEqual([422, "invalid_input"]);
  });

  it("refuses a missing or ended session with 401, a cross-site write and a wrong media type", async () => {
    await start(on());
    expect((await fetch(url("/push"))).status).toBe(401);
    expect((await get("/push", ENDED)).status).toBe(401);
    expect((await get("/push/preferences", ENDED)).status).toBe(401);
    expect((await send("PUT", "/push/subscription", subscription(), ENDED)).status).toBe(401);
    const crossSite = await send(
      "PUT",
      "/push/subscription",
      subscription(),
      TOKEN,
      "https://evil.invalid",
    );
    expect(crossSite.status).toBe(403);
    const text = await fetch(url("/push/preferences"), {
      method: "PUT",
      headers: { origin: ORIGIN, "content-type": "text/plain", ...cookieOf(TOKEN) },
      body: "{}",
    });
    expect(text.status).toBe(415);
    expect(memory.subscriptions.size).toBe(0);
  });
});
