import { describe, expect, it } from "vitest";

import { pushOutcomeOf, pushPayload, pushRequestHeaders } from "./index.ts";

const ID = "0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

describe("pushRequestHeaders", () => {
  it("builds the headers", () => {
    expect(
      pushRequestHeaders({ authorization: "vapid t=a, k=b", ttlSeconds: 3600, urgency: "normal" }),
    ).toEqual(
      Object.fromEntries([
        ["Content-Encoding", "aes128gcm"],
        ["Content-Type", "application/octet-stream"],
        ["TTL", "3600"],
        ["Urgency", "normal"],
        ["Authorization", "vapid t=a, k=b"],
      ]),
    );
  });

  it("adds a valid Topic", () => {
    const h = pushRequestHeaders({
      authorization: "x",
      ttlSeconds: 0,
      urgency: "high",
      topic: "a".repeat(32),
    });
    expect(h["Topic"]).toBe("a".repeat(32));
  });

  it("refuses bad topic, ttl, urgency and authorization", () => {
    const base = { authorization: "x", ttlSeconds: 10, urgency: "low" } as const;
    expect(() => pushRequestHeaders({ ...base, topic: "a".repeat(33) })).toThrow(RangeError);
    expect(() => pushRequestHeaders({ ...base, topic: "a b" })).toThrow(RangeError);
    expect(() => pushRequestHeaders({ ...base, topic: "" })).toThrow(RangeError);
    expect(() => pushRequestHeaders({ ...base, ttlSeconds: -1 })).toThrow(RangeError);
    expect(() => pushRequestHeaders({ ...base, ttlSeconds: 1.5 })).toThrow(RangeError);
    expect(() => pushRequestHeaders({ ...base, urgency: "urgent" as "low" })).toThrow(RangeError);
    expect(() => pushRequestHeaders({ ...base, authorization: "a\r\nX: y" })).toThrow(RangeError);
    expect(() => pushRequestHeaders({ ...base, authorization: "" })).toThrow(RangeError);
  });
});

describe("pushOutcomeOf", () => {
  it.each([
    [200, "sent"],
    [201, "sent"],
    [202, "sent"],
    [404, "gone"],
    [410, "gone"],
    [429, "retry"],
    [500, "retry"],
    [503, "retry"],
    [599, "retry"],
    [400, "failed"],
    [401, "failed"],
    [403, "failed"],
    [413, "failed"],
    [204, "failed"],
    [301, "failed"],
    [600, "failed"],
    [0, "failed"],
  ] as const)("status %i is %s", (status, outcome) => {
    expect(pushOutcomeOf(status)).toBe(outcome);
  });
});

describe("pushPayload", () => {
  it("carries only version, category and id", () => {
    const text = new TextDecoder().decode(
      pushPayload({ category: "revision", notificationId: ID }),
    );
    expect(JSON.parse(text)).toEqual({ v: 1, category: "revision", notificationId: ID });
  });

  it("refuses an id that is not a lowercase UUID", () => {
    for (const id of ["", "x", ID.toUpperCase(), `${ID} `, "Ana Horvat"]) {
      expect(() => pushPayload({ category: "deadline", notificationId: id })).toThrow(RangeError);
    }
  });
});
