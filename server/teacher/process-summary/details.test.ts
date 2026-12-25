import { expect, it } from "vitest";

import type { EvidenceSegment } from "../../domain/index.ts";

import { processSummaryDetails, type ProcessSummaryV1 } from "./details.ts";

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
