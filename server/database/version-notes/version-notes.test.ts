import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";
import { createVersionNotes, isVersionNote, VERSION_NOTES_PAGE_SIZE } from "./index.ts";

function portFor(rows: unknown[]) {
  const calls: unknown[] = [];
  const withActor: WithActor = (token, work) =>
    work({
      async query(sql: string, values: readonly unknown[]) {
        calls.push({ token, sql, values });
        return { rows, rowCount: rows.length };
      },
    } as ActorTransaction);
  return { port: createVersionNotes(withActor), calls };
}

describe("version notes", () => {
  it("reads one page with the caller's session, asking for one row more", async () => {
    const { port, calls } = portFor([
      { revision: "7", note: "Prvi red.\nDrugi red." },
      { revision: "3", note: "Uvod" },
    ]);
    expect(await port.list("session", "work", 9)).toEqual({
      status: "ok",
      notes: [
        { revision: 7, note: "Prvi red.\nDrugi red." },
        { revision: 3, note: "Uvod" },
      ],
      nextBeforeRevision: null,
    });
    expect(calls).toEqual([
      {
        token: "session",
        sql: expect.stringContaining("list_version_notes($1, $2, $3)"),
        values: ["work", 9, VERSION_NOTES_PAGE_SIZE + 1],
      },
    ]);
  });

  it("names the next page only when the extra row is there", async () => {
    const rows = Array.from({ length: VERSION_NOTES_PAGE_SIZE + 1 }, (_, i) => ({
      revision: String(500 - i),
      note: "Uvod",
    }));
    const full = await portFor(rows).port.list("session", "work", null);
    expect(full).toMatchObject({ status: "ok", nextBeforeRevision: 301 });
    expect(full.status === "ok" && full.notes.length).toBe(VERSION_NOTES_PAGE_SIZE);
    const last = await portFor(rows.slice(1)).port.list("session", "work", null);
    expect(last).toMatchObject({ status: "ok", nextBeforeRevision: null });
  });

  it.each([
    ["a revision at the bound", [{ revision: "9", note: "Uvod" }]],
    ["a wrong order", ["3", "7"].map((revision) => ({ revision, note: "Uvod" }))],
    ["a repeated revision", ["3", "3"].map((revision) => ({ revision, note: "Uvod" }))],
    ["revision zero", [{ revision: "0", note: "Uvod" }]],
    ["a revision as a number", [{ revision: 3, note: "Uvod" }]],
    ["no note", [{ revision: "3", note: null }]],
    ["a note outside the rule", [{ revision: "3", note: " Uvod" }]],
  ])("refuses an answer with %s", async (_name, rows) => {
    expect(await portFor(rows).port.list("session", "work", 9)).toEqual({ status: "unavailable" });
  });

  it("writes and deletes, and refuses an answer that says otherwise", async () => {
    const kept = portFor([{ kept: true }]);
    expect(await kept.port.set("session", "work", 3, "Uvod")).toEqual({ status: "ok" });
    expect(await kept.port.set("session", "work", 3, null)).toEqual({ status: "unavailable" });
    expect(kept.calls).toEqual(
      ["Uvod", null].map((note) => ({
        token: "session",
        sql: expect.stringContaining("set_version_note($1, $2, $3)"),
        values: ["work", 3, note],
      })),
    );
    const gone = portFor([{ kept: false }]).port;
    expect(await gone.set("session", "work", 3, null)).toEqual({ status: "ok" });
    expect(await gone.set("session", "work", 3, "Uvod")).toEqual({ status: "unavailable" });
    expect(await portFor([]).port.set("session", "work", 3, null)).toEqual({
      status: "unavailable",
    });
  });

  it("does not ask the database about a note outside the rule", async () => {
    const { port, calls } = portFor([{ kept: true }]);
    expect(await port.set("session", "work", 3, "c\u030c")).toEqual({ status: "invalid" });
    expect(calls).toEqual([]);
  });

  it("knows the rule of the text", () => {
    for (const good of ["a", "Prvi\n\ndrugi", "č".repeat(500), "😀".repeat(500)]) {
      expect(isVersionNote(good)).toBe(true);
    }
    for (const bad of [
      "",
      " a",
      "a\n",
      "\u00a0a",
      "a\tb",
      "a\r\nb",
      "a\u0085b",
      "a\u202eb",
      "a\u2066b",
      "a\ud800b",
      "c\u030c",
      "a".repeat(501),
      null,
      undefined,
      3,
    ]) {
      expect(isVersionNote(bad)).toBe(false);
    }
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD422", "invalid"],
    ["XX000", "unavailable"],
  ])("returns a closed status for %s", async (code, status) => {
    const port = createVersionNotes(async () => {
      throw Object.assign(new Error("private"), { code });
    });
    expect(await port.list("session", "work", null)).toEqual({ status });
    expect(await port.set("session", "work", 3, "Uvod")).toEqual({ status });
  });
});
