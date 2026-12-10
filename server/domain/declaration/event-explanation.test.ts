import { describe, expect, it } from "vitest";

import {
  EVENT_EXPLANATION_CONTEXTS,
  MAX_EVENT_EXPLANATION_CODE_POINTS,
  parseEventExplanationBody,
} from "./index.ts";

// NF-STUDENT-OBJASNJENJE: the body of work.event-explanations.post. Every text
// below is invented.
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("parseEventExplanationBody", () => {
  it("takes a context alone, with a text and with the explanation it replaces", () => {
    expect(parseEventExplanationBody({ eventId: "pastes/0", context: "dictated" })).toEqual({
      ok: true,
      input: { eventId: "pastes/0", context: "dictated", text: null, supersedes: null },
    });
    expect(
      parseEventExplanationBody({
        eventId: "imports/1",
        context: "own_notes",
        text: "Iz mojih bilježaka s predavanja.\nDrugi redak.",
        supersedes: ID,
      }),
    ).toEqual({
      ok: true,
      input: {
        eventId: "imports/1",
        context: "own_notes",
        text: "Iz mojih bilježaka s predavanja.\nDrugi redak.",
        supersedes: ID,
      },
    });
    expect(
      parseEventExplanationBody({
        eventId: "jumps/2",
        context: "other",
        text: "Prepisao sam rukopis",
        supersedes: null,
      }),
    ).toMatchObject({ ok: true, input: { text: "Prepisao sam rukopis", supersedes: null } });
  });

  it("knows exactly the closed list of contexts, none of them a verdict", () => {
    expect(EVENT_EXPLANATION_CONTEXTS).toEqual([
      "own_notes",
      "dictated",
      "own_earlier_text",
      "moved_within_work",
      "other",
    ]);
    for (const context of EVENT_EXPLANATION_CONTEXTS.filter((c) => c !== "other")) {
      expect(parseEventExplanationBody({ eventId: "pastes/0", context }).ok).toBe(true);
    }
  });

  it("takes 1000 code points and refuses 1001", () => {
    const max = "ž".repeat(MAX_EVENT_EXPLANATION_CODE_POINTS);
    expect(
      parseEventExplanationBody({ eventId: "pastes/0", context: "own_notes", text: max }).ok,
    ).toBe(true);
    expect(
      parseEventExplanationBody({ eventId: "pastes/0", context: "own_notes", text: `${max}a` }).ok,
    ).toBe(false);
  });

  it.each([
    ["not an object", "pastes/0"],
    ["an array", [{ eventId: "pastes/0", context: "dictated" }]],
    ["null", null],
    ["no event id", { context: "dictated" }],
    ["no context", { eventId: "pastes/0" }],
    ["an unknown key", { eventId: "pastes/0", context: "dictated", verdict: "ok" }],
    ["an unknown context", { eventId: "pastes/0", context: "suspicious" }],
    ["an event id in upper case", { eventId: "Pastes/0", context: "dictated" }],
    ["an event id of 129 characters", { eventId: `p${"a".repeat(128)}`, context: "dictated" }],
    ["other without a text", { eventId: "pastes/0", context: "other" }],
    ["other with a null text", { eventId: "pastes/0", context: "other", text: null }],
    ["an empty text", { eventId: "pastes/0", context: "own_notes", text: "" }],
    ["a text of blanks", { eventId: "pastes/0", context: "own_notes", text: "   " }],
    ["a text with an edge blank", { eventId: "pastes/0", context: "own_notes", text: " Bilješke" }],
    ["a text with a control", { eventId: "pastes/0", context: "own_notes", text: "a\u0007b" }],
    ["a text with a bidi override", { eventId: "pastes/0", context: "own_notes", text: "a‮b" }],
    ["a text not in NFC", { eventId: "pastes/0", context: "own_notes", text: "é" }],
    ["a text that is a number", { eventId: "pastes/0", context: "own_notes", text: 7 }],
    ["a supersedes that is no uuid", { eventId: "pastes/0", context: "dictated", supersedes: "x" }],
    [
      "a supersedes in upper case",
      { eventId: "pastes/0", context: "dictated", supersedes: ID.toUpperCase() },
    ],
  ])("refuses %s", (_label, body) => {
    expect(parseEventExplanationBody(body)).toEqual({ ok: false });
  });

  it("refuses an inherited or accessor key", () => {
    const inherited = Object.create({ context: "dictated" }) as Record<string, unknown>;
    inherited["eventId"] = "pastes/0";
    expect(parseEventExplanationBody(inherited)).toEqual({ ok: false });
    const accessor = { eventId: "pastes/0" };
    Object.defineProperty(accessor, "context", { get: () => "dictated", enumerable: true });
    expect(parseEventExplanationBody(accessor)).toEqual({ ok: false });
  });
});
