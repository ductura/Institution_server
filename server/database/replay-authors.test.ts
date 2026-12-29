import { describe, expect, it } from "vitest";
import { authorsResult, createReplayAuthorReader } from "./replay-authors.ts";
import type { WithActor } from "./with-actor.ts";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const MINUTE = "2026-10-12T08:03:00.000Z";
const PERSON = "10000000-0000-4000-8000-000000000001";

// Column names are the database's; built from pairs, as in replay-source.test.ts.
const row = (changes: readonly (readonly [string, unknown])[] = []): Record<string, unknown> =>
  Object.fromEntries([
    ["segment_hash", HASH_A],
    ["session_id", "sesija-1"],
    ["accepted_at", MINUTE],
    ["author_id", PERSON],
    ["given_name", "Izmišljena"],
    ["family_name", "Osoba"],
    ...changes,
  ]);

describe("authorsResult (IP-13)", () => {
  it("keeps the rows in their order, camelCase", () => {
    expect(authorsResult([row([["segment_hash", HASH_B]]), row()])).toEqual({
      status: "found",
      segments: [HASH_B, HASH_A].map((segmentHash) => ({
        segmentHash,
        sessionId: "sesija-1",
        acceptedAt: MINUTE,
        authorId: PERSON,
        givenName: "Izmišljena",
        familyName: "Osoba",
      })),
    });
    expect(authorsResult([])).toEqual({ status: "found", segments: [] });
  });

  it("keeps the segment of an account without a name, both names null", () => {
    const nameless = row([
      ["given_name", null],
      ["family_name", null],
    ]);
    expect(authorsResult([nameless])).toMatchObject({
      status: "found",
      segments: [{ authorId: PERSON, givenName: null, familyName: null }],
    });
  });

  it.each([
    ["no author", "author_id", null],
    ["an author that is no account", "author_id", "osoba"],
    ["a family name alone", "given_name", null],
    ["a given name alone", "family_name", null],
    ["an empty family name", "family_name", ""],
    ["a malformed session", "session_id", ""],
    ["a time with seconds", "accepted_at", "2026-10-12T08:03:07.000Z"],
    ["the same segment twice", "segment_hash", HASH_B],
  ])("refuses %s as unavailable, never a partial list", (_label, column, value) => {
    expect(authorsResult([row([["segment_hash", HASH_B]]), row([[column, value]])])).toEqual({
      status: "unavailable",
      reason: "authors_malformed",
    });
  });
});

describe("createReplayAuthorReader", () => {
  const readerOf = (failure: Error) =>
    createReplayAuthorReader((() => Promise.reject(failure)) as unknown as WithActor, "t");

  it("withholds a shared record without the required notice", async () => {
    const missing = Object.assign(new Error("not found"), { code: "ZD404" });
    expect(await readerOf(missing).readAuthors("rad-1")).toEqual({ status: "not_found" });
  });

  it("answers a dead session as unauthenticated and passes on every other failure", async () => {
    const dead = Object.assign(new Error("dead"), { code: "ZD401" });
    expect(await readerOf(dead).readAuthors("rad-1")).toEqual({ status: "unauthenticated" });
    const broken = new Error("broken");
    await expect(readerOf(broken).readAuthors("rad-1")).rejects.toBe(broken);
  });
});
