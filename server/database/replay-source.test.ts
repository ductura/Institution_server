// DAN-818, attack plan ductura/server#136 A and E: the rows of the two replay
// RPCs are checked before they leave server/database; a missing session is
// 401, a row of another form is unavailable, never "not found" and never a
// partial answer. Every identifier and hash below is invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../test-support/work-ref/index.ts";
import {
  createReplayResolutionReader,
  createReplaySessionReader,
  createReplaySource,
  createReplaySuggestionReader,
  resolutionsResult,
  sessionsResult,
  sourceResult,
  suggestionsResult,
} from "./replay-source.ts";
import type { ActorTransaction, WithActor } from "./with-actor.ts";

const TOKEN = "izmisljeni-token-evidencije-000000000000001";
const INSTITUTION = "11111111-1111-4111-8111-111111111111";
const DOC = "dokument-izmisljeni-zv-1";
const WORK = { id: DOC, shownId: DOC };
const A = "a".repeat(64);
const B = "b".repeat(64);
const FOUND = {
  outcome: "found",
  institution_id: INSTITUTION,
  evidence_package_id: "paket-izmisljeni-1",
  segment_hashes: [A, B],
};

function sourceWith(answer: (text: string) => Record<string, unknown>[] | Error) {
  const seen: { text: string; values: readonly unknown[] | undefined; token: unknown }[] = [];
  const withActor = (async (token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ text, values, token });
        const rows = answer(text);
        if (rows instanceof Error) throw rows;
        return { rows: rows as never[], rowCount: rows.length };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { source: createReplaySource(withRefs(withActor), TOKEN), seen };
}

const zd401 = () => Object.assign(new Error("izmisljena greska"), { code: "ZD401" });

describe("sourceResult", () => {
  it("names the institution and package from the row and the head from the last hash", () => {
    expect(sourceResult([FOUND], WORK)).toEqual({
      status: "found",
      documentId: DOC,
      withheld: false,
      institutionId: INSTITUTION,
      evidencePackageId: "paket-izmisljeni-1",
      head: { segmentHash: B, segmentCount: 2 },
      segmentHashes: [A, B],
    });
    expect(sourceResult([{ ...FOUND, segment_hashes: [] }], WORK)).toMatchObject({ head: null });
  });

  it("names the real work and says that its names are withheld from the caller", () => {
    expect(sourceResult([FOUND], { id: DOC, shownId: "oznaka-izmisljena" })).toMatchObject({
      status: "found",
      documentId: DOC,
      withheld: true,
    });
  });

  it("keeps not_found and unavailable apart", () => {
    expect(sourceResult([{ outcome: "not_found" }], WORK)).toEqual({ status: "not_found" });
    expect(sourceResult([{ outcome: "unavailable" }], WORK)).toEqual({
      status: "unavailable",
      reason: "source_unavailable",
    });
  });

  it.each([
    ["no row", []],
    ["two rows", [FOUND, FOUND]],
    ["an unknown outcome", [{ ...FOUND, outcome: "teacher" }]],
    ["an institution that is not a UUID", [{ ...FOUND, institution_id: "ustanova-1" }]],
    ["no institution", [{ ...FOUND, institution_id: null }]],
    ["a package id with a slash", [{ ...FOUND, evidence_package_id: "../paket" }]],
    ["no package", [{ ...FOUND, evidence_package_id: null }]],
    ["a package id that is a number", [{ ...FOUND, evidence_package_id: 7 }]],
    ["no outcome", [{ ...FOUND, outcome: undefined }]],
    ["an uppercase hash", [{ ...FOUND, segment_hashes: [A.toUpperCase()] }]],
    ["hashes that are not a list", [{ ...FOUND, segment_hashes: A }]],
  ])("%s is unavailable, never not_found", (_, rows) => {
    expect(sourceResult(rows as Record<string, unknown>[], WORK)).toEqual({
      status: "unavailable",
      reason: "source_malformed",
    });
  });
});

describe("createReplaySource", () => {
  it("presents the token to withActor and passes only the document id", async () => {
    const { source, seen } = sourceWith(() => [FOUND]);
    await source.readSource(DOC);
    expect(seen).toEqual([
      { text: expect.stringContaining("app.read_replay_source($1)"), values: [DOC], token: TOKEN },
    ]);
  });

  it("reads the work that a label names", async () => {
    const labels = Object.fromEntries([["oznaka-izmisljena", DOC]]);
    const values: unknown[] = [];
    const withActor = (async (_token, fn) =>
      fn({
        async query(_text, given) {
          values.push(...(given ?? []));
          return { rows: [FOUND] as never[], rowCount: 1 };
        },
      })) as WithActor;
    const source = createReplaySource(withRefs(withActor, labels), TOKEN);
    expect(await source.readSource("oznaka-izmisljena")).toMatchObject({
      documentId: DOC,
      withheld: true,
    });
    expect(values).toEqual([DOC]);
  });

  it("is unauthenticated on ZD401 and rethrows any other error", async () => {
    expect(await sourceWith(() => zd401()).source.readSource(DOC)).toEqual({
      status: "unauthenticated",
    });
    expect(await sourceWith(() => zd401()).source.readCheckpoints(DOC, [A])).toEqual({
      status: "unauthenticated",
    });
    const other = new Error("izmisljeni pad");
    await expect(sourceWith(() => other).source.readSource(DOC)).rejects.toBe(other);
    await expect(sourceWith(() => other).source.readCheckpoints(DOC, [A])).rejects.toBe(other);
  });

  it("maps checkpoint texts by hash; a hash without a row is simply absent", async () => {
    const { source, seen } = sourceWith(() => [{ content_hash: A, body: "{}" }]);
    const result = await source.readCheckpoints(DOC, [A, B]);
    expect(result).toEqual({ status: "found", texts: new Map([[A, "{}"]]) });
    expect(seen[0]?.values).toEqual([DOC, [A, B]]);
  });

  it.each([
    [
      "a duplicate hash",
      [
        { content_hash: A, body: "{}" },
        { content_hash: A, body: "{}" },
      ],
    ],
    ["a body that is not text", [{ content_hash: A, body: null }]],
    ["a hash that is not text", [{ content_hash: 1, body: "{}" }]],
  ])("%s makes the checkpoints unavailable", async (_, rows) => {
    expect(await sourceWith(() => rows).source.readCheckpoints(DOC, [A])).toEqual({
      status: "unavailable",
      reason: "checkpoints_malformed",
    });
  });
});

describe("resolutionsResult (F4-EDI-R05-SRV B1)", () => {
  it("names each segment and its base; no row is no resolution", () => {
    expect(
      resolutionsResult([
        { segment_hash: A, conflict_base_revision: "0" },
        { segment_hash: B, conflict_base_revision: 1 },
      ]),
    ).toEqual({
      status: "found",
      marks: [
        { segmentHash: A, conflictBaseRevision: 0 },
        { segmentHash: B, conflictBaseRevision: 1 },
      ],
    });
    expect(resolutionsResult([])).toEqual({ status: "found", marks: [] });
  });

  it.each([
    ["a hash in capitals", { segment_hash: A.toUpperCase(), conflict_base_revision: 0 }],
    ["no hash", { conflict_base_revision: 0 }],
    ["a negative base", { segment_hash: A, conflict_base_revision: -1 }],
    ["a fractional base", { segment_hash: A, conflict_base_revision: 1.5 }],
    ["no base", { segment_hash: A, conflict_base_revision: null }],
    [
      "a base beyond a safe integer",
      { segment_hash: A, conflict_base_revision: "9007199254740993" },
    ],
    ["a base that is no number", { segment_hash: A, conflict_base_revision: "x" }],
  ])("is unavailable for %s, never a partial answer", (_label, row) => {
    expect(resolutionsResult([{ segment_hash: B, conflict_base_revision: 0 }, row])).toEqual({
      status: "unavailable",
      reason: "resolutions_malformed",
    });
  });

  it("is unavailable when one segment is named twice", () => {
    const row = { segment_hash: A, conflict_base_revision: 0 };
    expect(resolutionsResult([row, row])).toMatchObject({ status: "unavailable" });
  });
});

describe("createReplayResolutionReader", () => {
  function readerWith(answer: () => Record<string, unknown>[] | Error) {
    const seen: { text: string; values: readonly unknown[] | undefined; token: unknown }[] = [];
    const withActor = (async (token, fn) =>
      fn({
        async query(text, values) {
          seen.push({ text, values, token });
          const rows = answer();
          if (rows instanceof Error) throw rows;
          return { rows: rows as never[], rowCount: rows.length };
        },
      })) as WithActor;
    return { reader: createReplayResolutionReader(withRefs(withActor), TOKEN), seen };
  }

  it("reads through app.read_replay_resolutions with only the document id as a parameter", async () => {
    const { reader, seen } = readerWith(() => [{ segment_hash: A, conflict_base_revision: 2 }]);
    await expect(reader.readResolutions(DOC)).resolves.toEqual({
      status: "found",
      marks: [{ segmentHash: A, conflictBaseRevision: 2 }],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.text).toContain("app.read_replay_resolutions($1)");
    expect(seen[0]?.values).toEqual([DOC]);
    expect(seen[0]?.token).toBe(TOKEN);
  });

  it("answers unauthenticated for ZD401 and rethrows anything else", async () => {
    await expect(readerWith(zd401).reader.readResolutions(DOC)).resolves.toEqual({
      status: "unauthenticated",
    });
    const other = new Error("izmisljeni kvar");
    await expect(readerWith(() => other).reader.readResolutions(DOC)).rejects.toBe(other);
  });
});

describe("sessionsResult (REPRO-SESIJE-SRV)", () => {
  const MINUTE = "2026-10-12T08:03:00.000Z";
  // Column names are the database's; built from pairs, as in server/http tests.
  const row = (hash: unknown, session: unknown, minute: unknown): Record<string, unknown> =>
    Object.fromEntries([
      ["segment_hash", hash],
      ["session_id", session],
      ["accepted_at", minute],
      ["received_offline", false],
    ]);

  it("keeps the rows in their order, camelCase", () => {
    expect(sessionsResult([row(B, "sesija-2", MINUTE), row(A, "sesija-1", MINUTE)])).toEqual({
      status: "found",
      segments: [
        { segmentHash: B, sessionId: "sesija-2", acceptedAt: MINUTE, late: false },
        { segmentHash: A, sessionId: "sesija-1", acceptedAt: MINUTE, late: false },
      ],
    });
    expect(sessionsResult([])).toEqual({ status: "found", segments: [] });
  });

  it.each([
    ["a hash that is no SHA-256", row("A".repeat(64), "s", MINUTE)],
    ["no session", row(A, null, MINUTE)],
    ["an empty session", row(A, "", MINUTE)],
    ["a session with a blank at its edge", row(A, " s", MINUTE)],
    ["a session with a control character", row(A, "s\u0085", MINUTE)],
    ["a session over 256 characters", row(A, "s".repeat(257), MINUTE)],
    ["a time with seconds", row(A, "s", "2026-10-12T08:03:07.000Z")],
    ["a time not in UTC", row(A, "s", "2026-10-12T08:03:00.000+01:00")],
    ["a time that is no date", row(A, "s", "2026-13-40T08:03:00.000Z")],
    ["a missing arrival flag", { ...row(A, "s", MINUTE), ["received_offline"]: null }],
    ["a time as a Date", row(A, "s", new Date(MINUTE))],
  ])("refuses %s as unavailable, never a partial list", (_label, bad) => {
    expect(sessionsResult([row(B, "s", MINUTE), bad])).toEqual({
      status: "unavailable",
      reason: "sessions_malformed",
    });
  });

  it("refuses the same segment twice", () => {
    expect(sessionsResult([row(A, "s", MINUTE), row(A, "t", MINUTE)])).toMatchObject({
      status: "unavailable",
    });
  });
});

describe("createReplaySessionReader", () => {
  function readerWith(answer: () => Record<string, unknown>[] | Error) {
    const seen: { text: string; values: readonly unknown[] | undefined; token: unknown }[] = [];
    const withActor = (async (token, fn) =>
      fn({
        async query(text, values) {
          seen.push({ text, values, token });
          const rows = answer();
          if (rows instanceof Error) throw rows;
          return { rows: rows as never[], rowCount: rows.length };
        },
      })) as WithActor;
    return { reader: createReplaySessionReader(withRefs(withActor), TOKEN), seen };
  }

  it("reads through app.read_replay_sessions_with_arrivals with only the document id as a parameter", async () => {
    const minute = "2026-10-12T08:03:00.000Z";
    const { reader, seen } = readerWith(() => [
      Object.fromEntries([
        ["segment_hash", A],
        ["session_id", "sesija-1"],
        ["accepted_at", minute],
        ["received_offline", false],
      ]),
    ]);
    await expect(reader.readSessions(DOC)).resolves.toEqual({
      status: "found",
      segments: [{ segmentHash: A, sessionId: "sesija-1", acceptedAt: minute, late: false }],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.text).toContain("app.read_replay_sessions_with_arrivals($1)");
    expect(seen[0]?.values).toEqual([DOC]);
    expect(seen[0]?.token).toBe(TOKEN);
  });

  it("answers unauthenticated for ZD401 and rethrows anything else", async () => {
    await expect(readerWith(zd401).reader.readSessions(DOC)).resolves.toEqual({
      status: "unauthenticated",
    });
    const other = new Error("izmisljeni kvar");
    await expect(readerWith(() => other).reader.readSessions(DOC)).rejects.toBe(other);
  });
});

describe("suggestionsResult (SRV-PRIJEDLOG-DNEVNIK)", () => {
  const ID = "0e4a5b6c-7d8e-4f90-8a1b-2c3d4e5f6a7b";
  const OTHER = "1e4a5b6c-7d8e-4f90-8a1b-2c3d4e5f6a7b";
  const ANCHOR = {
    nodeId: "0f1e2d3c-4b5a-4968-8776-655443322110",
    quote: "tri trga",
    prefix: "ima ",
    suffix: ".",
    startHint: 20,
    endHint: 28,
  };
  const row = (patch: Record<string, unknown> = {}) => ({
    segmentHash: A,
    suggestionId: ID,
    authorRole: "teacher",
    anchor: ANCHOR,
    revision: "2",
    beforeRevision: "1",
    ...patch,
  });

  it("keeps each event as the database answers it, the revision before as a number", () => {
    expect(
      suggestionsResult([
        row(),
        row({ segmentHash: B, suggestionId: OTHER, revision: 3, beforeRevision: 2 }),
      ]),
    ).toEqual({
      status: "found",
      events: [
        {
          segmentHash: A,
          suggestionId: ID,
          authorRole: "teacher",
          anchor: ANCHOR,
          revision: 2,
          beforeRevision: 1,
        },
        {
          segmentHash: B,
          suggestionId: OTHER,
          authorRole: "teacher",
          anchor: ANCHOR,
          revision: 3,
          beforeRevision: 2,
        },
      ],
    });
    expect(suggestionsResult([])).toEqual({ status: "found", events: [] });
  });

  it("answers unavailable for any row it cannot vouch for, never a shorter list", () => {
    for (const bad of [
      row({ segmentHash: "A".repeat(64) }),
      row({ suggestionId: "nije-id" }),
      row({ authorRole: "student" }),
      row({ authorRole: null }),
      row({ anchor: { ...ANCHOR, author: "x" } }),
      row({ anchor: { ...ANCHOR, startHint: 1.5 } }),
      row({ anchor: null }),
      row({ revision: "0", beforeRevision: "-1" }),
      row({ beforeRevision: "0" }),
      row({ revision: "abc" }),
      row({ revision: "9007199254740993", beforeRevision: "9007199254740992" }),
    ]) {
      expect(suggestionsResult([row({ segmentHash: B, suggestionId: OTHER }), bad])).toEqual({
        status: "unavailable",
        reason: "suggestions_malformed",
      });
    }
    // One event per segment and per suggestion.
    expect(suggestionsResult([row(), row({ suggestionId: OTHER })])).toMatchObject({
      status: "unavailable",
    });
    expect(suggestionsResult([row(), row({ segmentHash: B })])).toMatchObject({
      status: "unavailable",
    });
  });
});

describe("createReplaySuggestionReader", () => {
  function readerWith(answer: () => Record<string, unknown>[] | Error) {
    const seen: { text: string; values: readonly unknown[] | undefined; token: unknown }[] = [];
    const withActor = (async (token, fn) =>
      fn({
        async query(text, values) {
          seen.push({ text, values, token });
          const rows = answer();
          if (rows instanceof Error) throw rows;
          return { rows: rows as never[], rowCount: rows.length };
        },
      })) as WithActor;
    return { reader: createReplaySuggestionReader(withRefs(withActor), TOKEN), seen };
  }

  it("reads through app.read_replay_suggestions with only the document id as a parameter", async () => {
    const { reader, seen } = readerWith(() => []);
    await expect(reader.readSuggestions(DOC)).resolves.toEqual({ status: "found", events: [] });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.text).toContain("app.read_replay_suggestions($1)");
    expect(seen[0]?.values).toEqual([DOC]);
    expect(seen[0]?.token).toBe(TOKEN);
  });

  it("answers unauthenticated for ZD401 and rethrows anything else", async () => {
    await expect(readerWith(zd401).reader.readSuggestions(DOC)).resolves.toEqual({
      status: "unauthenticated",
    });
    const other = new Error("izmisljeni kvar");
    await expect(readerWith(() => other).reader.readSuggestions(DOC)).rejects.toBe(other);
  });
});
