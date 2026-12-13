// Web Push on the dev fake server (SRV-PUSH): on, with an invented key; the
// subscriptions and the switches are kept per account. Every value is invented.
import { describe, expect, it } from "vitest";

import { FAKE_PUSH_PUBLIC_KEY, fakePushEndpoints, PUSH_HANDLERS } from "./push-routes.ts";

const STUDENT = { id: "demo-student-1" };
const OTHER = { id: "demo-student-2" };
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/demo-push-1";

type Answer = { status?: number; body?: Record<string, unknown>; error?: string };
const call = (id: keyof typeof PUSH_HANDLERS, input: Record<string, unknown>) =>
  (PUSH_HANDLERS[id] as unknown as (input: unknown) => Answer)({
    account: STUDENT,
    query: {},
    params: {},
    body: {},
    now: new Date("2026-12-13T10:00:00.000Z"),
    ...input,
  });

describe("the fake Web Push", () => {
  it("is on with the invented key, for a signed-in caller only", () => {
    expect(call("push.status.get", {}).body).toEqual({
      enabled: true,
      applicationServerKey: FAKE_PUSH_PUBLIC_KEY,
    });
    expect(call("push.status.get", { account: null }).error).toBe("unauthorized");
    expect(FAKE_PUSH_PUBLIC_KEY).toMatch(/^B[A-Za-z0-9_-]{86}$/u);
  });

  it("keeps a subscription per account and withdraws it", () => {
    const account = { id: "demo-student-3" };
    const body = { endpoint: ENDPOINT, keys: { p256dh: "x", auth: "y" }, expirationTime: null };
    expect(call("push.subscription.put", { account, body }).status).toBe(204);
    expect(call("push.subscription.put", { account, body }).status).toBe(204);
    expect(fakePushEndpoints(account)).toEqual([ENDPOINT]);
    expect(
      call("push.subscription.delete", { account: OTHER, body: { endpoint: ENDPOINT } }).status,
    ).toBe(204);
    expect(fakePushEndpoints(account)).toEqual([ENDPOINT]);
    expect(call("push.subscription.delete", { account, body: { endpoint: ENDPOINT } }).status).toBe(
      204,
    );
    expect(fakePushEndpoints(account)).toEqual([]);
    expect(call("push.subscription.put", { account: null, body }).error).toBe("unauthorized");
  });

  it("keeps the ten newest subscriptions", () => {
    const account = { id: "demo-student-4" };
    for (let i = 0; i < 12; i += 1) {
      const endpoint = `https://fcm.googleapis.com/fcm/send/demo-push-${i}`;
      call("push.subscription.put", { account, body: { endpoint } });
    }
    expect(fakePushEndpoints(account)).toHaveLength(10);
    expect(fakePushEndpoints(account)[0]).toBe("https://fcm.googleapis.com/fcm/send/demo-push-2");
  });

  it("answers all three switches on until they are saved", () => {
    const account = { id: "demo-student-5" };
    const on = { revision: true, deadline: true, mentorComment: true };
    expect(call("push.preferences.get", { account }).body).toEqual(on);
    const off = { revision: false, deadline: true, mentorComment: false };
    expect(call("push.preferences.put", { account, body: off }).body).toEqual(off);
    expect(call("push.preferences.get", { account }).body).toEqual(off);
    expect(call("push.preferences.get", { account: STUDENT }).body).toEqual(on);
    expect(call("push.preferences.put", { account: null, body: off }).error).toBe("unauthorized");
  });
});
