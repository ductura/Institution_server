// ED-OGL-6-SRV: the message to the mentor as the route takes it. NFC, then
// trim; empty is none; the rest is the rule of a revision text (at most 2000
// code points, no control or invisible formatting characters). Invented texts.
import { describe, expect, it } from "vitest";

import { normalizeSubmissionMessage, SUBMISSION_MESSAGE_MAX } from "./submission-message.ts";

describe("normalizeSubmissionMessage", () => {
  it("has the bound of a revision text", () => {
    expect(SUBMISSION_MESSAGE_MAX).toBe(2000);
  });

  it.each([
    [undefined, null],
    [null, null],
    ["", null],
    ["   \n\t ", null],
    ["  Izmišljena poruka.  ", "Izmišljena poruka."],
    ["e\u0301", "\u00e9"],
    [" Prvi red.\nDrugi red. ", "Prvi red.\nDrugi red."],
  ])("takes %j as %j", (value, expected) => {
    expect(normalizeSubmissionMessage(value)).toEqual({ ok: true, message: expected });
  });

  it("counts code points, not UTF-16 units, and trims before counting", () => {
    const astral = "\u{1d400}".repeat(SUBMISSION_MESSAGE_MAX);
    expect(normalizeSubmissionMessage(astral)).toEqual({ ok: true, message: astral });
    const padded = ` ${"m".repeat(SUBMISSION_MESSAGE_MAX)} `;
    expect(normalizeSubmissionMessage(padded)).toEqual({
      ok: true,
      message: "m".repeat(SUBMISSION_MESSAGE_MAX),
    });
  });

  it.each([
    ["one code point over the bound", "m".repeat(SUBMISSION_MESSAGE_MAX + 1)],
    ["astral over the bound", "\u{1d400}".repeat(SUBMISSION_MESSAGE_MAX + 1)],
    ["a control character", "a\u0007b"],
    ["a bidi override", "a\u202eb"],
    ["only a zero-width space", "\u200b"],
    ["a number", 42],
    ["an object", { text: "x" }],
    ["an array", ["x"]],
    ["a boolean", true],
  ])("refuses %s", (_label, value) => {
    expect(normalizeSubmissionMessage(value)).toEqual({ ok: false });
  });
});
