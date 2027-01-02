import { expect, it } from "vitest";

import type { EvidenceSegment } from "../../domain/index.ts";

import { processSummaryDetails, replayActivity, type ProcessSummaryV1 } from "./details.ts";

const minute = (hm: string) => `2026-11-20T${hm}:00.000Z`;
const empty: ProcessSummaryV1 = {
  summaryFormat: "ductus-process-summary-v1",
  sessions: { evidenceKind: "observed", breakAboveMinutes: 30, count: 0, items: [] },
  pastes: { evidenceKind: "observed", listedAboveCharacters: 200, listed: [], smallerCount: 0 },
  gaps: { evidenceKind: "observed", items: [] },
  recordState: "complete",
};

it("uses the session spans and excludes the union of overlapping gaps inside them", () => {
  const observed: ProcessSummaryV1 = {
    ...empty,
    sessions: {
      ...empty.sessions,
      count: 2,
      items: [
        { from: minute("09:00"), to: minute("09:20") },
        { from: minute("10:00"), to: minute("10:05") },
      ],
    },
    gaps: {
      evidenceKind: "observed",
      items: [
        { previousEndedAt: minute("09:10"), nextStartedAt: minute("09:15") },
        { previousEndedAt: minute("08:55"), nextStartedAt: minute("09:12") },
        { previousEndedAt: minute("09:18"), nextStartedAt: minute("09:16") },
        { previousEndedAt: minute("09:30"), nextStartedAt: minute("09:50") },
      ],
    },
    recordState: "has_gaps",
  };
  expect(processSummaryDetails(observed, [])).toEqual({
    summary: observed,
    activeEditingMinutes: 10,
    keyEvents: [],
    largestPasteCharacters: 0,
    deletionCount: 0,
  });
});

it("reports zero when the accepted package has no edits", () => {
  expect(processSummaryDetails(empty, [])).toEqual({
    summary: empty,
    activeEditingMinutes: 0,
    keyEvents: [],
    largestPasteCharacters: 0,
    deletionCount: 0,
  });
});

// PRIKAZ-RADA-SRV-POLJA: invented events, only the fields the counts read.
const text = (value: string) => ({ type: "text", text: value });
const replace = (from: number, to: number, inserted = "") => ({
  stepType: "replace",
  from,
  to,
  ...(inserted === "" ? {} : { slice: { content: [text(inserted)] } }),
});
const segmentOf = (events: { source: string; steps: unknown[] }[]) =>
  ({ events }) as unknown as EvidenceSegment;

it("gives the largest single paste whatever the threshold, and counts edits that remove text", () => {
  const segments = [
    segmentOf([
      { source: "paste", steps: [replace(1, 1, "Izmišljeno")] },
      { source: "keyboard", steps: [replace(3, 5)] },
      { source: "keyboard", steps: [replace(2, 2, "č😀")] },
    ]),
    segmentOf([
      { source: "paste", steps: [replace(4, 4, "abc"), replace(7, 7, "de")] },
      // Typing over a selection is one deletion, with however many steps.
      { source: "keyboard", steps: [replace(1, 4, "x"), replace(1, 2)] },
      { source: "drop", steps: [replace(1, 1, "Izmišljeni dulji tekst")] },
      { source: "keyboard", steps: [{ stepType: "replace", from: 1, to: 3, structure: true }] },
      { source: "keyboard", steps: [{ stepType: "addMark", from: 1, to: 3 }] },
    ]),
  ];
  expect(processSummaryDetails(empty, segments)).toMatchObject({
    largestPasteCharacters: 10,
    deletionCount: 2,
  });
});

it("reports zero for both when nothing was pasted or removed", () => {
  const segments = [segmentOf([{ source: "keyboard", steps: [replace(1, 1, "a")] }])];
  expect(processSummaryDetails(empty, segments)).toMatchObject({
    largestPasteCharacters: 0,
    deletionCount: 0,
  });
});

it("counts a paste in a table cell by its text, and writing in a cell as no deletion", () => {
  const id = "00000000-0000-4000-8000-0000000000c1";
  const cell = (value: string, nodeId: string | null) => ({
    slice: { content: [{ type: "table", attrs: { nodeId, rows: [["Izmišljeno", value]] } }] },
  });
  const wrote = (value: string) => ({ stepType: "replace", from: 2, to: 3, ...cell(value, id) });
  const pasted = "x".repeat(900);
  const letters = Array.from({ length: 500 }, (_, index) => ({
    source: "editor",
    steps: [wrote(pasted + "y".repeat(index + 1))],
  }));
  // One record without a gap: the sequence goes on over both segments.
  let sequence = 0;
  const inOrder = (events: { source: string; steps: unknown[] }[]) =>
    segmentOf(events.map((event) => ({ ...event, sequence: (sequence += 1) })));
  const segments = [
    inOrder([
      {
        source: "editor",
        steps: [
          { stepType: "replace", from: 2, to: 2, ...cell("", null) },
          { stepType: "attr", pos: 2, attr: "nodeId", value: id },
        ],
      },
      { source: "paste", steps: [wrote(pasted)] },
    ]),
    inOrder([...letters, { source: "editor", steps: [wrote(pasted.slice(1))] }]),
  ];
  expect(processSummaryDetails(empty, segments)).toMatchObject({
    largestPasteCharacters: 900,
    deletionCount: 1,
  });
});

const observed = (from: string, to: string) =>
  ({
    observedStartedAt: minute(from),
    observedEndedAt: minute(to),
    events: [],
  }) as unknown as EvidenceSegment;

const oneSession: ProcessSummaryV1 = {
  ...empty,
  sessions: {
    ...empty.sessions,
    count: 1,
    items: [{ from: minute("09:00"), to: minute("09:20") }],
  },
};

it.each([
  ["09:10", 20],
  ["09:11", 14],
  ["09:20", 5],
] as const)(
  "R03 keeps the five-minute boundary and excludes longer pauses until %s",
  (resume, expected) => {
    const segments = [observed("09:00", "09:05"), observed(resume, "09:20")];
    const result = processSummaryDetails(oneSession, segments);
    expect(result.activeEditingMinutes).toBe(expected);
    expect(result.summary.sessions).toEqual(oneSession.sessions);
  },
);

it("uses the furthest observed end, including a late tab, without reordering evidence", () => {
  const segments = [
    observed("09:00", "09:08"),
    observed("09:14", "09:20"),
    observed("09:01", "09:02"),
  ];
  const original = [...segments];
  expect(processSummaryDetails(oneSession, segments).activeEditingMinutes).toBe(14);
  expect(segments).toEqual(original);
  expect(
    processSummaryDetails(oneSession, [...segments, observed("09:09", "09:10")])
      .activeEditingMinutes,
  ).toBe(20);
});

it("subtracts the union of an idle pause and a documented gap only once", () => {
  const gaps = {
    ...empty.gaps,
    items: [{ previousEndedAt: minute("09:04"), nextStartedAt: minute("09:09") }],
  };
  const summary = { ...oneSession, gaps, recordState: "has_gaps" as const };
  expect(
    processSummaryDetails(summary, [observed("09:00", "09:05"), observed("09:13", "09:20")])
      .activeEditingMinutes,
  ).toBe(11);
});

it("counts overlapping session minutes once and keeps disjoint sessions separate", () => {
  const segments = [
    observed("09:00", "09:10"),
    observed("09:04", "09:12"),
    observed("09:15", "09:20"),
  ];
  const items = segments.map((s) => ({ from: s.observedStartedAt, to: s.observedEndedAt }));
  const summary = {
    ...oneSession,
    sessions: { ...oneSession.sessions, count: items.length, items },
  };
  expect(processSummaryDetails(summary, segments).activeEditingMinutes).toBe(17);
});

const part = (sessionId: string, from: string, to: string) => ({
  ...observed(from, to),
  sessionId,
});

it("keeps the replay's runs and indices while excluding whole pauses over five minutes", () => {
  const segments = [
    part("a", "09:00", "09:02"),
    part("a", "09:07", "09:09"),
    part("a", "09:15", "09:19"),
    part("b", "09:20", "09:20"),
    part("a", "09:50", "09:51"),
    part("a", "10:22", "10:23"),
  ];
  expect(replayActivity(segments, 30)).toStrictEqual([
    { firstIndex: 0, lastIndex: 2, activeMinutes: 13 },
    { firstIndex: 3, lastIndex: 3, activeMinutes: 0 },
    {
      firstIndex: 4,
      lastIndex: 5,
      activeMinutes: 2,
      parts: [
        { firstIndex: 4, lastIndex: 4, activeMinutes: 1 },
        { firstIndex: 5, lastIndex: 5, activeMinutes: 1 },
      ],
    },
  ]);
  expect(replayActivity([], 30)).toStrictEqual([]);
});

it("counts a late overlap once, without reordering segments or charging an idle gap", () => {
  const segments = [
    part("a", "09:14", "09:17"),
    part("a", "09:00", "09:05"),
    part("a", "09:02", "09:08"),
    part("b", "09:09", "09:11"),
  ];
  expect(replayActivity(segments, 30)).toStrictEqual([
    { firstIndex: 0, lastIndex: 2, activeMinutes: 11 },
    { firstIndex: 3, lastIndex: 3, activeMinutes: 2 },
  ]);
  expect(segments[0]?.observedStartedAt).toBe(minute("09:14"));
});

it("withholds ambiguous minutes across openings but preserves known zero and touching spans", () => {
  expect(
    replayActivity(
      [
        part("a", "09:00", "09:20"),
        part("b", "09:02", "09:04"),
        part("c", "09:08", "09:11"),
        part("d", "09:10", "09:10"),
        part("e", "09:20", "09:21"),
      ],
      30,
    ),
  ).toStrictEqual([
    { firstIndex: 0, lastIndex: 0 },
    { firstIndex: 1, lastIndex: 1 },
    { firstIndex: 2, lastIndex: 2 },
    { firstIndex: 3, lastIndex: 3, activeMinutes: 0 },
    { firstIndex: 4, lastIndex: 4, activeMinutes: 1 },
  ]);
});

it("keeps an exact thirty minute pause in one card and applies the configured boundary", () => {
  const segments = [
    part("a", "09:00", "09:04"),
    part("a", "09:34", "09:36"),
    part("a", "10:07", "10:08"),
  ];
  expect(replayActivity(segments, 30)).toStrictEqual([
    {
      firstIndex: 0,
      lastIndex: 2,
      activeMinutes: 7,
      parts: [
        { firstIndex: 0, lastIndex: 1, activeMinutes: 6 },
        { firstIndex: 2, lastIndex: 2, activeMinutes: 1 },
      ],
    },
  ]);
  expect(replayActivity(segments, 31)).toStrictEqual([
    { firstIndex: 0, lastIndex: 2, activeMinutes: 7 },
  ]);
});

it("allows delayed observations to bridge an apparent pause without splitting or reordering", () => {
  const segments = [
    part("a", "09:00", "09:02"),
    part("a", "09:40", "09:44"),
    part("a", "09:21", "09:23"),
  ];
  expect(replayActivity(segments, 30)).toStrictEqual([
    { firstIndex: 0, lastIndex: 2, activeMinutes: 8 },
  ]);
  expect(segments[1]?.observedStartedAt).toBe(minute("09:40"));
});

it("does not invent a cut or minutes for reversed or interleaved groups", () => {
  const early = part("a", "09:00", "09:02");
  const late = part("a", "10:00", "10:04");
  expect(replayActivity([late, early], 30)).toStrictEqual([{ firstIndex: 0, lastIndex: 1 }]);
  expect(replayActivity([early, late, part("a", "09:04", "09:07")], 30)).toStrictEqual([
    { firstIndex: 0, lastIndex: 2 },
  ]);
});
