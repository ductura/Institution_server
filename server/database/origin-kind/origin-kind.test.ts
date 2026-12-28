// SRV-0910: the port of the composition by kind of origin over a fake withActor.
// Refusals are outcomes, a row of an unexpected shape is unavailable, and the
// answer has the six kinds in the order of the list, each with its characters
// and changes, and the basis they sum to (NF-NAS-6-SRV). All values are
// invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import {
  createOriginKind,
  ORIGIN_KINDS,
  ORIGIN_KINDS_WITH_UNKNOWN,
  type TypedBound,
} from "./index.ts";

const TOKEN = "izmisljeni-token-studenta-0000000000000001";
const ID = "00000000-0000-4000-8000-0000000000c1";

/** The rows of each query; a function answers per statement (PODRIJETLO-LEKTA-SRV). */
function port(answer: unknown, typedBound: TypedBound = null, notes = false) {
  const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ text, values });
        const rows =
          typeof answer === "function" ? (answer as (text: string) => unknown)(text) : answer;
        if (rows instanceof Error) throw rows;
        return { rows: rows as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { port: createOriginKind(withRefs(withActor), typedBound, notes), seen };
}
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });
/** The paragraph of the saved bodies: the BLOCK of the ranges below. */
const PARAGRAPH = "1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51";
/** A saved v1 body with that one paragraph. */
const bodyOf = (text: string, id = PARAGRAPH) =>
  JSON.stringify({
    nodes: [{ children: [{ marks: [], text, type: "text" }], id, type: "paragraph" }],
    schemaVersion: 1,
  });
/**
 * Answers per statement (PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV): the saved
 * texts by revision, the Lekta changes recorded with the revision before, and
 * the record.
 */
const saved =
  (
    texts: Record<number, string | null>,
    previous: unknown[] = [],
    recorded: unknown = [{ recorded: 1 }],
    owns = true,
  ) =>
  (text: string) => {
    if (text.includes("FROM evidence.document d")) return owns ? [{}] : [];
    if (text.includes("app.work_lekta_revision_texts")) {
      return (
        Object.entries(texts)
          .sort(([a], [b]) => Number(b) - Number(a))
          // ORIG-UPIS: the read of the lengths asks for the revision alone.
          .slice(0, text.includes("WHERE revision =") ? 1 : undefined)
          .map(([revision, body]) => ({
            revision,
            body: body === null ? "nije-dokument" : bodyOf(body),
          }))
      );
    }
    if (text.includes("app.work_lekta_edits")) return previous;
    return recorded;
  };
type Cell = string | number;
/** Six rows; characters and changes default to an empty kind (0 and 0). */
const six = (percents: Cell[], characters: Cell[] = [], changes: Cell[] = []) =>
  ORIGIN_KINDS.map((kind, index) => ({
    kind,
    percent: percents[index],
    characters: characters[index] ?? "0",
    changes: changes[index] ?? "0",
  }));

describe("origin composition port", () => {
  it("returns the six kinds in order with their counts and the basis they sum to", async () => {
    const { port: origin, seen } = port(
      six(
        ["60.0", "20.0", "0.0", "10.0", "0.0", "10.0"],
        ["600", "200", "0", "100", "0", "100"],
        ["40", "2", "0", "1", "0", "3"],
      ),
    );
    const result = await origin.composition(TOKEN, "izmisljeni-rad-0001");
    expect(result).toEqual({
      status: "ok",
      parts: six([60, 20, 0, 10, 0, 10], [600, 200, 0, 100, 0, 100], [40, 2, 0, 1, 0, 3]),
      basis: { characters: 1000, changes: 46 },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.text).toContain("percent, characters, changes");
    expect(seen[0]!.values).toEqual(["izmisljeni-rad-0001"]);
  });

  it("answers a basis of 0 while nothing is recorded", async () => {
    expect(
      await port(six([0, 0, 0, 0, 0, 0])).port.composition(TOKEN, "izmisljeni-rad-0001"),
    ).toEqual({
      status: "ok",
      parts: six([0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]),
      basis: { characters: 0, changes: 0 },
    });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD422", "invalid"],
    ["XX000", "unavailable"],
  ])("maps %s to %s", async (code, status) => {
    const { port: origin } = port(sqlError(code));
    expect(await origin.composition(TOKEN, "izmisljeni-rad-0001")).toEqual({ status });
  });

  it.each([
    ["five rows", six([0, 0, 0, 0, 0, 0]).slice(0, 5)],
    ["a kind out of order", [...six([0, 0, 0, 0, 0, 0])].reverse()],
    ["a share above 100", six([101, 0, 0, 0, 0, 0])],
    ["a share that is not a number", six(["x", 0, 0, 0, 0, 0])],
    ["characters that are not a number", six([100, 0, 0, 0, 0, 0], ["x"], [1])],
    ["negative characters", six([100, 0, 0, 0, 0, 0], ["-1"], [1])],
    ["fractional changes", six([100, 0, 0, 0, 0, 0], ["5"], ["1.5"])],
    ["characters without a change", six([100, 0, 0, 0, 0, 0], ["5"], ["0"])],
    ["a change without characters", six([0, 0, 0, 0, 0, 0], ["0"], ["1"])],
    [
      "a basis past 2^53-1",
      six([50, 50, 0, 0, 0, 0], ["9007199254740991", "9007199254740991"], ["1", "1"]),
    ],
  ])("answers unavailable for %s", async (_name, rows) => {
    const { port: origin } = port(rows);
    expect(await origin.composition(TOKEN, "izmisljeni-rad-0001")).toEqual({
      status: "unavailable",
    });
  });

  it("records a change and explains a paste through the RPCs", async () => {
    const recorded = port([{ id: ID }]);
    expect(await recorded.port.record(TOKEN, "izmisljeni-rad-0001", "typed", 12)).toEqual({
      status: "ok",
      id: ID,
    });
    expect(recorded.seen[0]!.values).toEqual(["izmisljeni-rad-0001", "typed", 12]);
    const explained = port([{ explained: true }]);
    expect(await explained.port.explain(TOKEN, "izmisljeni-rad-0001", ID)).toEqual({
      status: "ok",
      explained: true,
    });
    const bad = port([{ id: "nije-uuid" }]);
    expect(await bad.port.record(TOKEN, "izmisljeni-rad-0001", "typed", 12)).toEqual({
      status: "unavailable",
    });
  });

  const KEY = "00000000-0000-4000-8000-0000000000d1";

  it("ARH-S9b: with a request key asks the function with the key", async () => {
    const { port: origin, seen } = port([{ id: ID }]);
    expect(await origin.record(TOKEN, "izmisljeni-rad-0001", "typed", 12, KEY)).toEqual({
      status: "ok",
      id: ID,
    });
    expect(seen[0]!.text).toContain("app.work_origin_record_with_key($1, $2::uuid, $3, $4)");
    expect(seen[0]!.values).toEqual(["izmisljeni-rad-0001", KEY, "typed", 12]);
  });

  it("ARH-S9b: a key with other content (ZD409) is invalid; the route declares no 409", async () => {
    const { port: origin } = port(Object.assign(new Error("izmisljeno"), { code: "ZD409" }));
    expect(await origin.record(TOKEN, "izmisljeni-rad-0001", "typed", 12, KEY)).toEqual({
      status: "invalid",
    });
  });

  const BLOCK = "1b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a51";
  const row = (extra: Record<string, unknown> = {}) => ({
    revision: "7",
    blockId: BLOCK,
    start: 0,
    end: 40,
    kind: "assistant_match",
    segmentRef: "odlomak-1",
    ...extra,
  });

  /** Answers the ranges, and the Lekta changes to the read of app.work_lekta_edits. */
  const both = (ranges: unknown, lekta: unknown) => (text: string) =>
    text.includes("app.work_lekta_edits") ? lekta : ranges;
  const edit = (extra: Record<string, unknown> = {}) => ({
    blockId: BLOCK,
    start: 4,
    end: 9,
    before: "kuca",
    ...extra,
  });

  it("reads the ranges of a revision with the revision as a number", async () => {
    const { port: origin, seen } = port(
      both([row(), row({ start: 40, end: 52, kind: "typed", segmentRef: null })], []),
    );
    expect(await origin.segments(TOKEN, "izmisljeni-rad-0001", 9)).toEqual({
      status: "ok",
      revision: 7,
      segments: [
        { blockId: BLOCK, start: 0, end: 40, kind: "assistant_match", segmentRef: "odlomak-1" },
        { blockId: BLOCK, start: 40, end: 52, kind: "typed", segmentRef: null },
      ],
      lektaEdits: [],
    });
    expect(seen[0]!.values).toEqual(["izmisljeni-rad-0001", "9"]);
    // PODRIJETLO-LEKTA-SRV: the Lekta changes of exactly the revision answered.
    expect(seen[1]!.text).toContain("app.work_lekta_edits");
    expect(seen[1]!.values).toEqual(["izmisljeni-rad-0001", "7"]);
  });

  it("reads the Lekta changes of the revision answered: a replacement, a deletion and an insertion", async () => {
    const lekta = [
      edit(),
      edit({ start: 12, end: 12, before: "je je" }),
      edit({ start: 20, end: 21, before: "" }),
      edit({ start: 30, end: 32, before: "\u{1F600}x" }),
    ];
    const { port: origin } = port(both([row()], lekta));
    expect(await origin.segments(TOKEN, "izmisljeni-rad-0001", null)).toEqual({
      status: "ok",
      revision: 7,
      segments: [
        { blockId: BLOCK, start: 0, end: 40, kind: "assistant_match", segmentRef: "odlomak-1" },
      ],
      lektaEdits: lekta,
    });
  });

  it.each([
    ["an end below the start", [edit({ end: 3 })]],
    ["nothing replaced by nothing", [edit({ end: 4, before: "" })]],
    ["a block that is not a node id", [edit({ blockId: "odlomak" })]],
    ["a replaced text that is not text", [edit({ before: null })]],
    ["a replaced text over 2000 code points", [edit({ before: "a".repeat(2001) })]],
    ["a control character in the replaced text", [edit({ before: "a\u0007" })]],
    ["a negative start", [edit({ start: -1 })]],
  ])("answers unavailable for a Lekta change with %s", async (_name, lekta) => {
    const { port: origin } = port(both([row()], lekta));
    expect(await origin.segments(TOKEN, "izmisljeni-rad-0001", null)).toEqual({
      status: "unavailable",
    });
  });

  it("answers no revision and no ranges while none is recorded, and asks for the latest with null", async () => {
    const { port: origin, seen } = port([]);
    expect(await origin.segments(TOKEN, "izmisljeni-rad-0001", null)).toEqual({
      status: "ok",
      revision: null,
      segments: [],
      lektaEdits: [],
    });
    expect(seen[0]!.values).toEqual(["izmisljeni-rad-0001", null]);
    // Without a revision there are no Lekta changes to read.
    expect(seen).toHaveLength(1);
  });

  it.each([
    ["two revisions in one answer", [row(), row({ revision: "6" })]],
    ["an empty range", [row({ end: 0 })]],
    ["a kind outside the list", [row({ kind: "dictated" })]],
    ["a block that is not a node id", [row({ blockId: "odlomak" })]],
    ["a segmentRef with a control character", [row({ segmentRef: "a\u0007" })]],
    ["a negative revision", [row({ revision: "-1" })]],
  ])("answers unavailable for %s", async (_name, rows) => {
    const { port: origin } = port(rows);
    expect(await origin.segments(TOKEN, "izmisljeni-rad-0001", null)).toEqual({
      status: "unavailable",
    });
  });

  // ED-POB-37: ranges of the notes of a block, only with the setting.
  describe("notes", () => {
    const FOOTNOTED = JSON.stringify({
      nodes: [
        {
          children: [
            { marks: [], text: "Kuća 🏠", type: "text" },
            { type: "footnote", text: "Vidi 🏠." },
            { marks: [], text: ".", type: "text" },
            { type: "footnote", text: "Isto" },
          ],
          id: PARAGRAPH,
          type: "paragraph",
        },
      ],
      schemaVersion: 3,
      sources: [],
    });
    const footnoted = (text: string) => {
      if (text.includes("FROM evidence.document d")) return [{}];
      if (text.includes("app.work_lekta_revision_texts")) {
        return [{ revision: "3", body: FOOTNOTED }];
      }
      return [{ recorded: 1 }];
    };
    const segment = { blockId: BLOCK, start: 0, end: 4, kind: "typed", note: 1 } as const;
    const block = { blockId: BLOCK, start: 0, end: 4, kind: "typed" } as const;

    it("reads the note of a range; a range of the block has none", async () => {
      const { port: origin, seen } = port(
        both([row({ note: null }), row({ note: 0 })], []),
        null,
        true,
      );
      const got = await origin.segments(TOKEN, "izmisljeni-rad-0001", null);
      expect(got).toMatchObject({ status: "ok" });
      expect(got.status === "ok" && got.segments.map((s) => s.note)).toEqual([undefined, 0]);
      expect(got.status === "ok" && "note" in got.segments[0]!).toBe(false);
      expect(seen[0]!.text).toContain("app.work_origin_segments_notes(");
    });

    it.each([-1, 1.5, "0"])("answers unavailable for the note %s", async (note) => {
      const { port: origin } = port([row({ note })], null, true);
      expect(await origin.segments(TOKEN, "izmisljeni-rad-0001", null)).toEqual({
        status: "unavailable",
      });
    });

    it("records with the lengths of the notes by their place, in code points", async () => {
      const { port: origin, seen } = port(footnoted, null, true);
      expect(
        await origin.recordSegments(TOKEN, "izmisljeni-rad-0001", 3, [segment], []),
      ).toMatchObject({
        status: "ok",
      });
      const { text, values } = seen.at(-1)!;
      expect(text).toContain("app.work_origin_segments_record_notes(");
      expect(JSON.parse(values![2] as string)).toEqual([segment]);
      expect(JSON.parse(values![6] as string)).toEqual({ [PARAGRAPH]: 7 });
      expect(JSON.parse(values![7] as string)).toEqual({ [PARAGRAPH]: [7, 4] });
    });

    it("without the setting records with the statement of before", async () => {
      const { port: origin, seen } = port(footnoted);
      await origin.recordSegments(TOKEN, "izmisljeni-rad-0001", 3, [block], []);
      expect(seen.at(-1)!.text).toContain("app.work_origin_segments_record_text(");
      expect(seen.at(-1)!.values).toHaveLength(7);
    });
  });

  // ORIG-UPIS, OU-1a (Ductus#2106): the shares of the ranges of a revision.
  describe("shares", () => {
    const rows = (of: Record<string, unknown>, characters: Record<string, number> = {}) =>
      ORIGIN_KINDS_WITH_UNKNOWN.map((kind) => ({
        kind,
        percent: characters[kind] === undefined ? "0" : "100.0",
        characters: String(characters[kind] ?? 0),
        shownRevision: "7",
        revision: "7",
        state: "complete",
        basisCharacters: "50",
        textCharacters: "50",
        countVersion: of.revision === null ? null : 1,
        ...of,
      }));
    const typed = { typed: 50 };

    it("answers the shares with the state and the basis the database gives", async () => {
      const { port: origin, seen } = port(rows({}, typed));
      const result = await origin.shares(TOKEN, "izmisljeni-rad-0001", null);
      expect(result).toMatchObject({
        status: "ok",
        shares: {
          shownRevision: 7,
          revision: 7,
          state: "complete",
          basisCharacters: 50,
          textCharacters: 50,
        },
      });
      expect(result.status === "ok" && result.shares.parts[0]).toEqual({
        kind: "typed",
        percent: 100,
        characters: 50,
      });
      expect(seen[0]!.text).toContain("app.work_origin_shares_counted($1, $2::bigint)");
      expect(seen[0]!.values).toEqual(["izmisljeni-rad-0001", null]);
      await origin.shares(TOKEN, "izmisljeni-rad-0001", 5);
      expect(seen[1]!.values).toEqual(["izmisljeni-rad-0001", "5"]);
    });

    it.each([
      ["none", { revision: null, basisCharacters: "0", textCharacters: null }, {}],
      ["shared_work", { revision: null, basisCharacters: "0", textCharacters: "9" }, {}],
      ["mismatch", { basisCharacters: "0" }, {}],
      ["older_revision", { revision: "6", textCharacters: null }, typed],
      ["unknown_length", { textCharacters: null }, typed],
      ["partial", { basisCharacters: "80", textCharacters: "80" }, typed],
    ])("answers the state %s", async (state, of, characters) => {
      const { port: origin } = port(rows({ state, ...of }, characters));
      expect(await origin.shares(TOKEN, "izmisljeni-rad-0001", null)).toMatchObject({
        status: "ok",
        shares: { state },
      });
    });

    it.each([
      ["six kinds", rows({}, typed).slice(0, 6)],
      ["another order of the kinds", rows({}, typed).reverse()],
      ["an unknown state", rows({ state: "covered" }, typed)],
      ["complete, though a part has no range", rows({ basisCharacters: "80" }, typed)],
      ["complete of a text of unknown length", rows({ textCharacters: null }, typed)],
      ["partial that covers everything", rows({ state: "partial" }, typed)],
      ["shares where there is no data", rows({ state: "none", revision: null }, typed)],
      ["a revision above the one shown", rows({ revision: "8" }, typed)],
      ["no revision with shares", rows({ revision: null }, typed)],
      ["a percent past 100", rows({ percent: "100.1" }, typed)],
      ["no way of counting for a recorded revision", rows({ countVersion: null }, typed)],
      ["an unknown way of counting", rows({ countVersion: 3 }, typed)],
      ["no rows", []],
    ])("answers unavailable for %s", async (_name, answer) => {
      const { port: origin } = port(answer);
      expect(await origin.shares(TOKEN, "izmisljeni-rad-0001", null)).toEqual({
        status: "unavailable",
      });
    });

    it.each([
      ["ZD401", "unauthenticated"],
      ["ZD403", "not_found"],
      ["ZD422", "invalid"],
      ["57014", "unavailable"],
    ])("a refusal %s is %s", async (code, status) => {
      const { port: origin } = port(sqlError(code));
      expect(await origin.shares(TOKEN, "izmisljeni-rad-0001", null)).toEqual({ status });
    });
  });

  it("records the ranges of a revision once; a second time is a conflict", async () => {
    const segments = [{ blockId: BLOCK, start: 0, end: 40, kind: "typed" as const }];
    const recorded = port(saved({}));
    expect(await recorded.port.recordSegments(TOKEN, "izmisljeni-rad-0001", 7, segments)).toEqual({
      status: "ok",
      recorded: 1,
    });
    // Without a bound the check is off: both parameters go to the database as
    // null; without Lekta changes an empty array goes with the ranges.
    expect(recorded.seen[1]!.text).toContain("app.work_origin_segments_record_text");
    expect(recorded.seen[1]!.values).toEqual([
      "izmisljeni-rad-0001",
      "7",
      JSON.stringify(segments),
      null,
      null,
      "[]",
      null,
    ]);
    // PODRIJETLO-LEKTA-SRV: the Lekta changes go in the same call, once they
    // hold against the saved text (PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV).
    const lekta = [{ blockId: BLOCK, start: 4, end: 4, before: " je" }];
    const withLekta = port(saved({ 7: "Kuća bijela.", 6: "Kuća je bijela." }));
    await withLekta.port.recordSegments(TOKEN, "izmisljeni-rad-0001", 7, segments, lekta);
    expect(withLekta.seen).toHaveLength(4);
    expect(withLekta.seen[3]!.text).toContain("app.work_origin_segments_record_text");
    expect(withLekta.seen[3]!.values![5]).toBe(JSON.stringify(lekta));
    // ED-NEMOGUC-UNOS-SRV: a configured bound goes to the database with the ranges.
    const bounded = port(saved({}), { perSecond: 10, reserve: 50 });
    await bounded.port.recordSegments(TOKEN, "izmisljeni-rad-0001", 7, segments);
    expect(bounded.seen[1]!.values).toEqual([
      "izmisljeni-rad-0001",
      "7",
      JSON.stringify(segments),
      10,
      50,
      "[]",
      null,
    ]);
    for (const code of ["ZD409", "23505"]) {
      const again = port(sqlError(code));
      expect(await again.port.recordSegments(TOKEN, "izmisljeni-rad-0001", 7, segments)).toEqual({
        status: "conflict",
      });
    }
    const refused = port(sqlError("ZD403"));
    expect(await refused.port.recordSegments(TOKEN, "izmisljeni-rad-0001", 7, segments)).toEqual({
      status: "not_found",
    });
  });

  // PODRIJETLO-LEKTA-PROVJERA-BEFORE-SRV: the server checks the Lekta changes
  // against the saved text before it records anything; it never takes the
  // client's replaced text or range on trust.
  describe("the Lekta changes against the saved text", () => {
    const segments = [{ blockId: BLOCK, start: 0, end: 10, kind: "typed" as const }];
    const record = (answer: unknown, lekta: unknown[]) => {
      const it = port(answer);
      return {
        seen: it.seen,
        outcome: it.port.recordSegments(TOKEN, "izmisljeni-rad-0001", 7, segments, lekta as never),
      };
    };
    const kuca = [{ blockId: BLOCK, start: 0, end: 4, before: "Kuca" }];

    it("reads the texts of the revision and the one before, then the changes recorded before, then records", async () => {
      const { seen, outcome } = record(saved({ 7: "Kuća je bijela.", 6: "Kuca je bijela." }), kuca);
      expect(await outcome).toEqual({ status: "ok", recorded: 1 });
      expect(seen.map((query) => query.text.match(/app\.[a-z_]+/)![0])).toEqual([
        "app.work_lekta_revision_texts",
        "app.work_lekta_edits",
        "app.work_lekta_revision_texts",
        "app.work_origin_segments_record_text",
      ]);
      expect(seen[0]!.values).toEqual(["izmisljeni-rad-0001", "7"]);
      expect(seen[1]!.values).toEqual(["izmisljeni-rad-0001", "6"]);
    });

    it.each([
      [
        "an invented replaced text",
        saved({ 7: "Kuća je bijela.", 6: "Kuca je bijela." }),
        [{ ...kuca[0], before: "Moja kuca" }],
      ],
      [
        "a range away from Lekta's text",
        saved({ 7: "Kuća je bijela.", 6: "Kuca je bijela." }),
        [{ ...kuca[0], start: 1, end: 5 }],
      ],
      ["a range past the block", saved({ 7: "Kuća.", 6: "Kuca." }), [{ ...kuca[0], end: 40 }]],
      [
        "a block the revision does not have",
        saved({ 7: "Kuća.", 6: "Kuca." }),
        [{ ...kuca[0], blockId: "2b0c2d3e-4f50-4a61-8b72-0c1d2e3f4a52" }],
      ],
      ["no saved text of the revision", saved({ 6: "Kuca." }), kuca],
      ["no saved text of the revision before", saved({ 7: "Kuća." }), kuca],
      ["a saved revision that is no text document", saved({ 7: null, 6: "Kuca." }), kuca],
      ["a change the revision before did not record", saved({ 7: "Kuća.", 6: "Kuća." }, []), kuca],
    ])("is invalid for %s, and nothing is recorded", async (_name, answer, lekta) => {
      const { seen, outcome } = record(answer, lekta);
      expect(await outcome).toEqual({ status: "invalid" });
      expect(seen.some((query) => query.text.includes("segments_record_text"))).toBe(false);
    });

    it("holds a change carried from the revision before, as recorded there", async () => {
      const { outcome } = record(
        saved({ 7: "Kuća.", 6: "Kuća." }, [{ blockId: BLOCK, start: 0, end: 4, before: "Kuca" }]),
        kuca,
      );
      expect(await outcome).toEqual({ status: "ok", recorded: 1 });
    });

    it("is not_found for a member who reads a shared document but does not own it", async () => {
      const texts = { 7: "Kuća je bijela.", 6: "Kuca je bijela." };
      const invented = [{ ...kuca[0], before: "Moja kuca" }];
      const { seen, outcome } = record(saved(texts, [], undefined, false), invented);
      expect(await outcome).toEqual({ status: "not_found" });
      expect(seen.some((query) => query.text.includes("segments_record_text"))).toBe(false);
      const refused = record(saved(texts, [], sqlError("ZD403"), false), kuca);
      expect(await refused.outcome).toEqual({ status: "not_found" });
    });

    it("is not_found when another reads the texts, unavailable for a row of another revision", async () => {
      expect(await record(sqlError("ZD403"), kuca).outcome).toEqual({ status: "not_found" });
      const other = (text: string) =>
        text.includes("app.work_lekta_revision_texts")
          ? [{ revision: "3", body: bodyOf("Kuća.") }]
          : [];
      expect(await record(other, kuca).outcome).toEqual({ status: "unavailable" });
    });

    // ORIG-UPIS (Ductus#2106): the length of the text goes with every recording.
    it("without Lekta changes reads only the text of the revision itself", async () => {
      const { seen, outcome } = record(saved({ 7: "Kuća 🏠.", 6: "Kuca." }), []);
      expect(await outcome).toEqual({ status: "ok", recorded: 1 });
      expect(seen).toHaveLength(2);
      expect(seen[0]!.text).toContain("WHERE revision = $2::bigint");
      expect(seen[0]!.values).toEqual(["izmisljeni-rad-0001", "7"]);
      // Code points, as the ranges: the emoji is one.
      expect(seen[1]!.values![6]).toBe(JSON.stringify({ [PARAGRAPH]: 7 }));
    });

    it("names a block of the saved text in lower case, as the ranges are recorded", async () => {
      const { seen, outcome } = record(
        (text: string) =>
          text.includes("app.work_lekta_revision_texts")
            ? [{ revision: "7", body: bodyOf("Kuća.", PARAGRAPH.toUpperCase()) }]
            : [{ recorded: 1 }],
        [],
      );
      expect(await outcome).toEqual({ status: "ok", recorded: 1 });
      expect(seen[1]!.values![6]).toBe(JSON.stringify({ [PARAGRAPH]: 5 }));
    });

    it.each([
      ["no saved text", {}],
      ["a saved revision that is no text document", { 7: null }],
    ])("records with an unknown length for %s", async (_name, texts) => {
      const { seen, outcome } = record(saved(texts), []);
      expect(await outcome).toEqual({ status: "ok", recorded: 1 });
      expect(seen[1]!.values![6]).toBeNull();
    });
  });
});
