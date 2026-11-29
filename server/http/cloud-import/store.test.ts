import { describe, expect, it } from "vitest";

import { createCloudSessionStore, MAX_TOKEN_LIFETIME_MS } from "./store.ts";

const pending = (sessionKey: string, expiresAt: number) => ({
  sessionKey,
  provider: "google" as const,
  codeVerifier: "izmisljeni-verifikator",
  returnPath: "/",
  expiresAt,
});

describe("the in-memory store of cloud connections", () => {
  it("gives a consent once and never after it expired", () => {
    const store = createCloudSessionStore();
    store.startConnect("s1", pending("k", 100), 0);
    store.startConnect("s2", pending("k", 100), 0);
    expect(store.takeConnect("s1", 50)?.sessionKey).toBe("k");
    expect(store.takeConnect("s1", 50)).toBeUndefined();
    expect(store.takeConnect("s2", 100)).toBeUndefined();
  });

  it("keeps a token per session and provider, at most an hour", () => {
    const store = createCloudSessionStore();
    store.putToken("k", "google", "t", 10 * MAX_TOKEN_LIFETIME_MS, 0);
    expect(store.token("k", "google", 1)).toBe("t");
    expect(store.token("k", "microsoft", 1)).toBeUndefined();
    expect(store.token("drugi", "google", 1)).toBeUndefined();
    expect(store.token("k", "google", MAX_TOKEN_LIFETIME_MS)).toBeUndefined();
  });

  it("drops a token and gives it back once", () => {
    const store = createCloudSessionStore();
    store.putToken("k", "google", "t", 1000, 0);
    expect(store.dropToken("k", "google")).toBe("t");
    expect(store.dropToken("k", "google")).toBeUndefined();
  });

  it("stays bounded: expired entries go first, then the oldest", () => {
    const store = createCloudSessionStore({ pending: 2, tokens: 2 });
    store.startConnect("a", pending("k", 10), 0);
    store.startConnect("b", pending("k", 1000), 0);
    store.startConnect("c", pending("k", 1000), 20);
    expect(store.takeConnect("a", 0)).toBeUndefined();
    expect(store.takeConnect("b", 20)).toBeDefined();
    store.putToken("k1", "google", "t1", 1000, 0);
    store.putToken("k2", "google", "t2", 1000, 0);
    store.putToken("k3", "google", "t3", 1000, 0);
    expect(store.token("k1", "google", 1)).toBeUndefined();
    expect(store.token("k3", "google", 1)).toBe("t3");
  });
});
