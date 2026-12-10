import { describe, expect, it } from "vitest";

import {
  canOpenIn,
  isOperatorText,
  isOpsIncidentState,
  isOpsJournalKind,
  journalShapeHolds,
  OPS_INCIDENT_STATES,
  OPS_NOTE_MAX,
  OPS_PUBLIC_MESSAGE_MAX,
} from "./alarm-board.ts";

describe("isOperatorText", () => {
  it("takes plain text and line feeds inside", () => {
    expect(isOperatorText("Spremište ne odgovara.", OPS_NOTE_MAX)).toBe(true);
    expect(isOperatorText("Prvi redak.\nDrugi redak.", OPS_NOTE_MAX)).toBe(true);
    expect(isOperatorText("x", 1)).toBe(true);
  });

  it("counts characters, not UTF-16 units, up to the limit", () => {
    expect(isOperatorText("č".repeat(OPS_PUBLIC_MESSAGE_MAX), OPS_PUBLIC_MESSAGE_MAX)).toBe(true);
    expect(isOperatorText("😀".repeat(OPS_PUBLIC_MESSAGE_MAX), OPS_PUBLIC_MESSAGE_MAX)).toBe(true);
    expect(isOperatorText("x".repeat(OPS_PUBLIC_MESSAGE_MAX + 1), OPS_PUBLIC_MESSAGE_MAX)).toBe(
      false,
    );
    expect(isOperatorText("x".repeat(OPS_NOTE_MAX + 1), OPS_NOTE_MAX)).toBe(false);
  });

  it.each([
    ["empty", ""],
    ["a leading space", " a"],
    ["a trailing space", "a "],
    ["a trailing line feed", "a\n"],
    ["a tab", "a\tb"],
    ["a carriage return", "a\rb"],
    ["a NUL", "a\u0000b"],
    ["DEL", "a\u007fb"],
    ["a leading no-break space", " a"],
  ])("refuses %s", (_why, value) => {
    expect(isOperatorText(value, OPS_NOTE_MAX)).toBe(false);
  });

  it("refuses what is not a string", () => {
    for (const value of [null, undefined, 1, ["a"], { a: 1 }]) {
      expect(isOperatorText(value, OPS_NOTE_MAX)).toBe(false);
    }
  });
});

describe("incident states", () => {
  it("knows the four states and no other", () => {
    for (const state of OPS_INCIDENT_STATES) expect(isOpsIncidentState(state)).toBe(true);
    for (const value of ["Resolved", "open", "", null, 0])
      expect(isOpsIncidentState(value)).toBe(false);
  });

  it("opens an incident in any state but resolved", () => {
    expect(canOpenIn("investigating")).toBe(true);
    expect(canOpenIn("identified")).toBe(true);
    expect(canOpenIn("monitoring")).toBe(true);
    expect(canOpenIn("resolved")).toBe(false);
    expect(canOpenIn("closed")).toBe(false);
  });
});

describe("journal entries", () => {
  const ack = {
    kind: "alarm_acknowledged" as const,
    alarmId: "00000000-0000-4000-8000-00000000a1a1",
    incidentId: null,
    state: null,
    note: null,
    publicMessage: null,
  };
  const update = {
    kind: "incident_updated" as const,
    alarmId: null,
    incidentId: "00000000-0000-4000-8000-00000000c0c1",
    state: "monitoring" as const,
    note: "Prati se.",
    publicMessage: null,
  };

  it("knows the three kinds", () => {
    expect(isOpsJournalKind("alarm_acknowledged")).toBe(true);
    expect(isOpsJournalKind("incident_opened")).toBe(true);
    expect(isOpsJournalKind("incident_updated")).toBe(true);
    expect(isOpsJournalKind("incident_deleted")).toBe(false);
  });

  it("holds an acknowledgment to its alarm alone", () => {
    expect(journalShapeHolds(ack)).toBe(true);
    expect(journalShapeHolds({ ...ack, note: "x" })).toBe(false);
    expect(journalShapeHolds({ ...ack, incidentId: update.incidentId })).toBe(false);
    expect(journalShapeHolds({ ...ack, alarmId: null })).toBe(false);
  });

  it("holds an incident row to its incident, state and note", () => {
    expect(journalShapeHolds(update)).toBe(true);
    expect(journalShapeHolds({ ...update, kind: "incident_opened" })).toBe(true);
    expect(journalShapeHolds({ ...update, note: null })).toBe(false);
    expect(journalShapeHolds({ ...update, state: null })).toBe(false);
    expect(journalShapeHolds({ ...update, incidentId: null })).toBe(false);
  });
});
