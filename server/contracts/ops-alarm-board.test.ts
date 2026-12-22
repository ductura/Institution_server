// NF-O-ALARMI-SRV: the contract of the operator's board of alarms and
// incidents and of the institutions' notices. Each case changes one place of
// an input that passes unchanged. All values are invented.
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { ROUTES } from "./index.ts";

function routeOf(id: string) {
  const route = ROUTES.find((r) => r.id === id);
  // No route, no pass: a missing schema throws instead of refusing everything.
  if (route === undefined) throw new Error(`${id} is not a route`);
  return route;
}
const bodyOf = (id: string) => routeOf(id).request.body!;
const answerOf = (id: string) => routeOf(id).responses[0]!.body!;

const ALARM = "00000000-0000-4000-8000-00000000a1a1";
const INCIDENT = "00000000-0000-4000-8000-00000000c1c1";
const FAK = "0e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a01";
const OPEN = {
  institutionId: FAK,
  alarmId: ALARM,
  state: "investigating",
  note: "Spremište ne odgovara.\nProvjeravamo.",
  publicMessage: "Predaja radova kasni.",
};
const INCIDENT_ROW = {
  incidentId: INCIDENT,
  institutionId: null,
  alarmId: null,
  state: "monitoring",
  publicMessage: null,
  openedAt: "2026-12-10T09:00:00.000Z",
  updatedAt: "2026-12-10T09:30:00.000Z",
  resolvedAt: null,
};

describe("ops.incidents.post body", () => {
  const schema = bodyOf("ops.incidents.post");

  it("takes an incident of one institution or of all, with or without a message", () => {
    expect(Value.Check(schema, OPEN)).toBe(true);
    expect(
      Value.Check(schema, { ...OPEN, institutionId: null, alarmId: null, publicMessage: null }),
    ).toBe(true);
    expect(
      Value.Check(schema, { ...OPEN, note: "x".repeat(2000), publicMessage: "y".repeat(500) }),
    ).toBe(true);
  });

  it.each([
    ["opened resolved", { state: "resolved" }],
    ["an unknown state", { state: "closed" }],
    ["an empty note", { note: "" }],
    ["a leading space", { note: " n" }],
    ["a trailing line feed", { note: "n\n" }],
    ["a tab", { note: "a\tb" }],
    ["a carriage return", { note: "a\rb" }],
    ["a NUL", { note: "a\u0000b" }],
    ["DEL", { publicMessage: "a\u007fb" }],
    ["a note too long", { note: "x".repeat(2001) }],
    ["a message too long", { publicMessage: "x".repeat(501) }],
    ["an empty message", { publicMessage: "" }],
    ["an institution that is no UUID", { institutionId: "fak-a" }],
    ["an upper-case UUID", { alarmId: "00000000-0000-4000-8000-00000000A1A1" }],
    ["a person named", { userId: FAK }],
  ])("refuses %s", (_why, over) => {
    const body = { ...OPEN, ...over };
    // Each case must differ from the passing input to mean anything.
    expect(body).not.toEqual(OPEN);
    expect(Value.Check(schema, body)).toBe(false);
  });

  it("refuses a missing field", () => {
    for (const key of Object.keys(OPEN)) {
      const body: Record<string, unknown> = { ...OPEN };
      delete body[key];
      expect([key, Value.Check(schema, body)]).toEqual([key, false]);
    }
  });
});

describe("ops.incident-updates.post body", () => {
  const schema = bodyOf("ops.incident-updates.post");
  const UPDATE = {
    incidentId: INCIDENT,
    state: "resolved",
    note: "Riješeno.",
    publicMessage: null,
  };

  it("takes every state, resolved too, and a message taken back", () => {
    for (const state of ["investigating", "identified", "monitoring", "resolved"]) {
      expect(Value.Check(schema, { ...UPDATE, state })).toBe(true);
    }
  });

  it("refuses an institution: an update never moves an incident", () => {
    expect(Value.Check(schema, { ...UPDATE, institutionId: FAK })).toBe(false);
  });
});

describe("answers", () => {
  it("an alarm is a kind of the system and nothing about a person", () => {
    const schema = answerOf("ops.alarms.get");
    const alarm = {
      alarmId: ALARM,
      kind: "ready_storage",
      category: "operational",
      firstRaisedAt: "2026-12-10T09:00:00.000Z",
      lastRaisedAt: "2026-12-10T09:20:00.000Z",
      raiseCount: 1,
      resolvedAt: null,
      acknowledgedAt: null,
      acknowledgedBy: null,
    };
    expect(Value.Check(schema, { alarms: [alarm], truncated: false })).toBe(true);
    expect(
      Value.Check(schema, { alarms: [{ ...alarm, kind: "student_typing" }], truncated: false }),
    ).toBe(false);
    expect(Value.Check(schema, { alarms: [{ ...alarm, userId: FAK }], truncated: false })).toBe(
      false,
    );
    expect(Value.Check(schema, { alarms: [{ ...alarm, riskScore: 1 }], truncated: false })).toBe(
      false,
    );
  });

  it("an incident carries no note; the journal does", () => {
    expect(Value.Check(answerOf("ops.incidents.post"), INCIDENT_ROW)).toBe(true);
    expect(Value.Check(answerOf("ops.incidents.post"), { ...INCIDENT_ROW, note: "n" })).toBe(false);
  });

  it("a notice carries its message and never a note, an alarm or an operator", () => {
    const schema = answerOf("platform.service-notices.get");
    const notice = {
      incidentId: INCIDENT,
      everyone: true,
      state: "monitoring",
      message: "Kratki prekidi rada.",
      openedAt: "2026-12-10T09:00:00.000Z",
      updatedAt: "2026-12-10T09:30:00.000Z",
      resolvedAt: null,
    };
    expect(Value.Check(schema, { notices: [notice] })).toBe(true);
    for (const extra of [
      { note: "n" },
      { alarmId: ALARM },
      { operatorId: FAK },
      { institutionId: FAK },
    ]) {
      expect([extra, Value.Check(schema, { notices: [{ ...notice, ...extra }] })]).toEqual([
        extra,
        false,
      ]);
    }
    expect(Value.Check(schema, { notices: [{ ...notice, message: null }] })).toBe(false);
    expect(Value.Check(schema, { notices: Array.from({ length: 51 }, () => notice) })).toBe(false);
  });

  it("ARH-S9b: both incident routes say a repeated requestKey answers with the present incident", () => {
    for (const id of ["ops.incidents.post", "ops.incident-updates.post"]) {
      const { requestKey } = bodyOf(id).properties as Record<string, { description?: string }>;
      for (const text of [routeOf(id).responses[0]!.description, requestKey?.description]) {
        expect(text).toContain("requestKey");
        expect(text).toContain("as it stands now, not as the first request left it");
      }
    }
  });

  it("the operator routes are operator paths, the notices are not", () => {
    for (const id of [
      "ops.alarms.get",
      "ops.alarm-acknowledgments.post",
      "ops.incidents.get",
      "ops.incidents.post",
      "ops.incident-updates.post",
    ]) {
      expect([id, routeOf(id).path.startsWith("/api/v1/ops/"), routeOf(id).access]).toEqual([
        id,
        true,
        "operator",
      ]);
    }
    expect(routeOf("platform.service-notices.get").path.startsWith("/api/v1/ops")).toBe(false);
  });
});
