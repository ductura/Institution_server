// STU-KALENDAR-VEZA: the calendar link composed over a fake port; invented data only.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { CalendarFeedStore } from "../database/index.ts";

import { createCalendarLinks } from "./index.ts";

const WORDS = {
  calendarName: "Demo: rokovi",
  summary: "Rok: {title}",
  mentorship: "Mentorski rad",
};
const TOKEN = "T".repeat(43);
const CREATED = "2026-12-11T09:00:00.000Z";

function fakeStore(change: Partial<CalendarFeedStore> = {}) {
  const hashes: Uint8Array[] = [];
  const store: CalendarFeedStore = {
    state: async () => ({ status: "ok", createdAt: CREATED }),
    rotate: async (_session, hash) => {
      hashes.push(hash);
      return { status: "ok", createdAt: CREATED };
    },
    revoke: async () => ({ status: "ok", revoked: true }),
    events: async (hash) => {
      hashes.push(hash);
      return { status: "ok", events: [] };
    },
    ...change,
  };
  return { store, hashes };
}

describe("createCalendarLinks", () => {
  it("hands the new secret back and gives the port only its SHA-256", async () => {
    const { store, hashes } = fakeStore();
    const links = createCalendarLinks(store, WORDS, { newToken: () => TOKEN });
    expect(await links.create("sesija")).toEqual({
      status: "ok",
      token: TOKEN,
      createdAt: CREATED,
    });
    expect(Buffer.from(hashes[0] ?? []).equals(createHash("sha256").update(TOKEN).digest())).toBe(
      true,
    );
  });

  it("refuses a secret of the wrong form and passes a refusal of the port on", async () => {
    const bad = createCalendarLinks(fakeStore().store, WORDS, { newToken: () => "kratko" });
    expect(await bad.create("sesija")).toEqual({ status: "unavailable" });
    const ended = fakeStore({ rotate: async () => ({ status: "unauthenticated" }) });
    expect(await createCalendarLinks(ended.store, WORDS).create("sesija")).toEqual({
      status: "unauthenticated",
    });
  });

  it("answers no link after a revocation", async () => {
    const links = createCalendarLinks(fakeStore().store, WORDS);
    expect(await links.revoke("sesija")).toEqual({ status: "ok", createdAt: null });
  });

  it("reads no feed for a malformed secret and renders one for a well-formed one", async () => {
    const { store, hashes } = fakeStore();
    const links = createCalendarLinks(store, WORDS, { now: () => new Date(CREATED) });
    expect(await links.feed("../nije-tajna")).toEqual({ status: "not_found" });
    expect(hashes).toHaveLength(0);
    const feed = await links.feed(TOKEN);
    expect(feed.status).toBe("ok");
    expect(feed.status === "ok" && feed.text).toContain("X-WR-CALNAME:Demo: rokovi\r\n");
  });
});
