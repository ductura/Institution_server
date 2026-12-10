import { afterEach, describe, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../database/with-actor.ts";
import {
  ACCOMMODATION_KINDS,
  evidenceConsiderations,
  kindsInOrder,
  readOwnWorkAccommodation,
  readWorkAccommodation,
  setWorkAccommodation,
} from "./work-accommodation.ts";

const ASSIGNMENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STUDENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TOKEN = "A".repeat(43);

function port(result: Promise<unknown>) {
  const query = vi.fn().mockReturnValue(result);
  const withActor = vi.fn(async (_token: unknown, fn: (tx: ActorTransaction) => Promise<unknown>) =>
    fn({ query } as ActorTransaction),
  ) as unknown as WithActor;
  return { query, withActor };
}
const rows = (row: Record<string, unknown> | null) =>
  Promise.resolve({ rows: row === null ? [] : [row] });
const fails = (code: string) =>
  Promise.reject(Object.assign(new Error("database error"), { code }));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("work accommodation RPC calls", () => {
  it("reads whether a work is marked and passes only the session, assignment and student", async () => {
    for (const marked of [true, false]) {
      const { query, withActor } = port(rows({ live: true, marked, kinds: [] }));
      expect(await readWorkAccommodation(TOKEN, withActor, ASSIGNMENT, STUDENT)).toEqual({
        kind: "ok",
        marked,
        kinds: [],
      });
      expect(withActor).toHaveBeenCalledWith(TOKEN, expect.any(Function));
      expect(query).toHaveBeenCalledExactlyOnceWith(
        "SELECT (SELECT user_id IS NOT NULL FROM app.current_actor()) AS live, (SELECT institution.work_accommodation($1, $2) FROM app.current_actor() a WHERE a.user_id IS NOT NULL) AS marked, (SELECT institution.work_accommodation_kinds($1, $2) FROM app.current_actor() a WHERE a.user_id IS NOT NULL) AS kinds",
        [ASSIGNMENT, STUDENT],
      );
    }
  });

  it("reads a work the caller may not see as missing, and a broken answer as unavailable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      await readWorkAccommodation(
        TOKEN,
        port(rows({ live: false, marked: null })).withActor,
        ASSIGNMENT,
        STUDENT,
      ),
    ).toEqual({ kind: "unauthorized" });
    // The database refuses an ended session with ZD401 before it answers a row.
    expect(
      await readWorkAccommodation(TOKEN, port(fails("ZD401")).withActor, ASSIGNMENT, STUDENT),
    ).toEqual({ kind: "unauthorized" });
    for (const result of [rows({ live: true, marked: null, kinds: null }), fails("ZD403")]) {
      expect(
        await readWorkAccommodation(TOKEN, port(result).withActor, ASSIGNMENT, STUDENT),
      ).toEqual({ kind: "notFound" });
    }
    for (const result of [
      rows(null),
      rows({ live: true, marked: "t" }),
      rows({ live: true, marked: 1 }),
      rows({ live: null, marked: true }),
      fails("57014"),
    ]) {
      expect(
        await readWorkAccommodation(TOKEN, port(result).withActor, ASSIGNMENT, STUDENT),
      ).toEqual({ kind: "unavailable" });
    }
    const { withActor } = port(rows({ live: true, marked: true }));
    expect(await readWorkAccommodation(TOKEN, withActor, "not-a-uuid", STUDENT)).toEqual({
      kind: "notFound",
    });
    expect(await readWorkAccommodation(TOKEN, withActor, ASSIGNMENT, "not-a-uuid")).toEqual({
      kind: "notFound",
    });
    expect(withActor).not.toHaveBeenCalled();
  });

  it("reads the caller's own mark with the caller taken from the session in the same statement", async () => {
    for (const marked of [true, false]) {
      const { query, withActor } = port(rows({ live: true, marked, kinds: [] }));
      expect(await readOwnWorkAccommodation(TOKEN, withActor, ASSIGNMENT)).toEqual({
        kind: "ok",
        marked,
        kinds: [],
      });
      expect(withActor).toHaveBeenCalledWith(TOKEN, expect.any(Function));
      expect(query).toHaveBeenCalledExactlyOnceWith(
        "SELECT (SELECT user_id IS NOT NULL FROM app.current_actor()) AS live, (SELECT institution.work_accommodation($1, a.user_id) FROM app.current_actor() a WHERE a.user_id IS NOT NULL) AS marked, (SELECT institution.work_accommodation_kinds($1, a.user_id) FROM app.current_actor() a WHERE a.user_id IS NOT NULL) AS kinds",
        [ASSIGNMENT],
      );
    }
  });

  it("reads an own mark without a live session as unauthorized, outside the caller's courses as missing, and a broken answer as unavailable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      await readOwnWorkAccommodation(
        TOKEN,
        port(rows({ live: false, marked: null })).withActor,
        ASSIGNMENT,
      ),
    ).toEqual({ kind: "unauthorized" });
    expect(
      await readOwnWorkAccommodation(TOKEN, port(fails("ZD401")).withActor, ASSIGNMENT),
    ).toEqual({ kind: "unauthorized" });
    for (const result of [rows({ live: true, marked: null, kinds: null }), fails("ZD403")]) {
      expect(await readOwnWorkAccommodation(TOKEN, port(result).withActor, ASSIGNMENT)).toEqual({
        kind: "notFound",
      });
    }
    for (const result of [rows(null), rows({ live: true, marked: "t" }), fails("57014")]) {
      expect(await readOwnWorkAccommodation(TOKEN, port(result).withActor, ASSIGNMENT)).toEqual({
        kind: "unavailable",
      });
    }
    const { withActor } = port(rows({ live: true, marked: true }));
    expect(await readOwnWorkAccommodation(TOKEN, withActor, "not-a-uuid")).toEqual({
      kind: "notFound",
    });
    expect(withActor).not.toHaveBeenCalled();
  });

  it("marks or unmarks the caller's own work and answers the state afterwards", async () => {
    for (const marked of [true, false]) {
      const { query, withActor } = port(rows({ kinds: [] }));
      expect(await setWorkAccommodation(TOKEN, withActor, ASSIGNMENT, marked)).toEqual({
        kind: "ok",
        marked,
        kinds: [],
      });
      // No list keeps the kinds in force (null to the database).
      expect(query).toHaveBeenCalledExactlyOnceWith(
        "SELECT institution.set_work_accommodation_kinds($1, $2, $3::text[]) AS kinds",
        [ASSIGNMENT, marked, null],
      );
    }
  });

  it("names the ZD codes of the write and logs neither the value nor the error text", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const cases = [
      ["ZD401", "unauthorized"],
      ["ZD403", "forbidden"],
      ["ZD409", "conflict"],
      ["ZD422", "invalidInput"],
      ["40001", "unavailable"],
      ["secret detail", "unavailable"],
    ] as const;
    for (const [code, kind] of cases) {
      expect(
        await setWorkAccommodation(TOKEN, port(fails(code)).withActor, ASSIGNMENT, true),
      ).toEqual({ kind });
    }
    for (const result of [
      rows(null),
      rows({ marked: true }),
      rows({ kinds: "{dictation}" }),
      rows({ kinds: ["dictation", "dictation"] }),
      rows({ kinds: ["dyslexia", "dictation"] }),
      rows({ kinds: ["other"] }),
    ]) {
      expect(await setWorkAccommodation(TOKEN, port(result).withActor, ASSIGNMENT, true)).toEqual({
        kind: "unavailable",
      });
    }
    const logged = error.mock.calls.flat().map(String);
    expect(logged.join(" ")).not.toContain("secret");
    expect(logged).toContain("40001");
    expect(logged.some((part) => /true|false|accommodation (?!call)/.test(part))).toBe(false);
  });

  it("refuses a malformed input before the database", async () => {
    const { withActor } = port(rows({ marked: true }));
    expect(await setWorkAccommodation(TOKEN, withActor, "not-a-uuid", true)).toEqual({
      kind: "forbidden",
    });
    expect(
      await setWorkAccommodation(TOKEN, withActor, ASSIGNMENT, "true" as unknown as boolean),
    ).toEqual({ kind: "invalidInput" });
    expect(
      await setWorkAccommodation(TOKEN, withActor, ASSIGNMENT, null as unknown as boolean),
    ).toEqual({ kind: "invalidInput" });
    expect(withActor).not.toHaveBeenCalled();
  });

  it("reads the kinds of a mark in the order of the list, and a broken pair as unavailable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { withActor } = port(
      rows({ live: true, marked: true, kinds: ["dictation", "dyslexia"] }),
    );
    expect(await readWorkAccommodation(TOKEN, withActor, ASSIGNMENT, STUDENT)).toEqual({
      kind: "ok",
      marked: true,
      kinds: ["dictation", "dyslexia"],
    });
    for (const row of [
      // A kind on an unmarked work, one answer without the other, or a list
      // the database never stores: never shown.
      { live: true, marked: false, kinds: ["dictation"] },
      { live: true, marked: true, kinds: null },
      { live: true, marked: null, kinds: [] },
      { live: true, marked: true, kinds: ["dyslexia", "dictation"] },
      { live: true, marked: true, kinds: ["dictation", "dictation"] },
      { live: true, marked: true, kinds: ["diagnosis"] },
    ]) {
      expect(
        await readWorkAccommodation(TOKEN, port(rows(row)).withActor, ASSIGNMENT, STUDENT),
      ).toEqual({ kind: "unavailable" });
      expect(await readOwnWorkAccommodation(TOKEN, port(rows(row)).withActor, ASSIGNMENT)).toEqual({
        kind: "unavailable",
      });
    }
  });

  it("sets the kinds of the caller's own mark and leaves their checking to the database", async () => {
    const { query, withActor } = port(rows({ kinds: ["dictation", "dyslexia"] }));
    expect(
      await setWorkAccommodation(TOKEN, withActor, ASSIGNMENT, true, ["dyslexia", "dictation"]),
    ).toEqual({ kind: "ok", marked: true, kinds: ["dictation", "dyslexia"] });
    expect(query).toHaveBeenCalledExactlyOnceWith(
      "SELECT institution.set_work_accommodation_kinds($1, $2, $3::text[]) AS kinds",
      [ASSIGNMENT, true, ["dyslexia", "dictation"]],
    );
    // Anything but a string reaches the database as "", which it refuses after
    // the role check, so a stranger still reads forbidden.
    const strange = port(fails("ZD422"));
    expect(
      await setWorkAccommodation(TOKEN, strange.withActor, ASSIGNMENT, true, [
        1,
        null,
        "dictation",
      ]),
    ).toEqual({ kind: "invalidInput" });
    expect(strange.query).toHaveBeenCalledExactlyOnceWith(expect.any(String), [
      ASSIGNMENT,
      true,
      ["", "", "dictation"],
    ]);
    // Kinds answered for an unmarked work are a broken answer.
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      await setWorkAccommodation(
        TOKEN,
        port(rows({ kinds: ["dictation"] })).withActor,
        ASSIGNMENT,
        false,
      ),
    ).toEqual({ kind: "unavailable" });
  });
});

describe("accommodation kinds and the evidence view", () => {
  it("keeps only known kinds, each once, in the order of the list", () => {
    expect(kindsInOrder(["dictation", "non_native_language"])).toEqual([
      "dictation",
      "non_native_language",
    ]);
    expect(kindsInOrder(["non_native_language", "dictation"])).toBeNull();
    expect(kindsInOrder([])).toEqual([]);
    for (const bad of [null, undefined, "dictation", ["dictation", "dictation"], ["x"], [1]]) {
      expect(kindsInOrder(bad)).toBeNull();
    }
  });

  it("explains each signal once, in the order of the signals, and never pasted text", () => {
    expect(evidenceConsiderations([])).toEqual([]);
    expect(evidenceConsiderations(["dictation"])).toEqual(["large_insertions", "uniform_rhythm"]);
    expect(evidenceConsiderations(["dyslexia", "screen_reader", "dictation"])).toEqual([
      "large_insertions",
      "uniform_rhythm",
      "long_pauses",
      "many_revisions",
    ]);
    for (const kind of ACCOMMODATION_KINDS) {
      expect(evidenceConsiderations([kind])).not.toContain("pasted_text");
    }
  });
});
