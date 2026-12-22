import { describe, expect, it } from "vitest";

import {
  isPasteSignEventId,
  parseEventExplanationBody,
  pasteSignBlockOf,
  PASTE_SIGN_EVENT_PREFIX,
} from "./index.ts";

// ZNAK-BILJESKA-IZVOZ-SRV: a note beside the sign of a part added at once is an
// event explanation that names a block and says something. Every text is invented.
const BLOCK = "0a000000-0000-4000-8000-000000000001";
const SIGN = `${PASTE_SIGN_EVENT_PREFIX}${BLOCK}`;
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const TEXT = "Odlomak sam prenijela iz svojih bilježaka.\nIzvor je u popisu.";

const parse = (over: Record<string, unknown>) =>
  parseEventExplanationBody({ eventId: SIGN, context: "own_notes", text: TEXT, ...over });

describe("the note beside a sign", () => {
  it("is taken with its place and its text, first and as a replacement", () => {
    expect(parse({})).toEqual({
      ok: true,
      input: { eventId: SIGN, context: "own_notes", text: TEXT, supersedes: null },
    });
    expect(parse({ context: "other", supersedes: ID })).toMatchObject({
      ok: true,
      input: { text: TEXT, supersedes: ID },
    });
    expect(parse({ text: "7" }).ok).toBe(true);
  });

  it.each([
    ["no text", undefined],
    ["a null text", null],
    ["an empty text", ""],
    ["blanks", "  \n "],
    ["a zero-width space", "\u200B"],
    ["a word joiner between blanks", "\u2060 \u2060"],
    ["a soft hyphen", "\u00AD"],
    ["a Hangul filler, a letter that draws nothing", "\u3164"],
    ["a variation selector", "\uFE0F"],
    ["only punctuation", "…"],
    ["a dash", "-"],
  ])("is refused with %s, so an empty note never clears a sign", (_label, text) => {
    expect(parse({ text })).toEqual({ ok: false });
    // Nor does an empty one replace a note that is there.
    expect(parse({ text, supersedes: ID })).toEqual({ ok: false });
  });

  it("leaves the other events as they were: a context alone still explains a paste", () => {
    expect(parse({ eventId: "pastes/0", text: null }).ok).toBe(true);
    expect(parse({ eventId: "paste-signs/0", text: null }).ok).toBe(true);
  });

  it.each([
    ["no block", PASTE_SIGN_EVENT_PREFIX],
    ["an ordinal", `${PASTE_SIGN_EVENT_PREFIX}0`],
    ["the nil uuid", `${PASTE_SIGN_EVENT_PREFIX}00000000-0000-0000-0000-000000000000`],
    ["something after the block", `${SIGN}/1`],
    ["an upper case block", `${PASTE_SIGN_EVENT_PREFIX}${BLOCK.toUpperCase()}`],
  ])("is refused with %s for a place", (_label, eventId) => {
    expect(isPasteSignEventId(eventId)).toBe(true);
    expect(pasteSignBlockOf(eventId)).toBeNull();
    expect(parse({ eventId })).toEqual({ ok: false });
  });

  it("names its block", () => {
    expect(pasteSignBlockOf(SIGN)).toBe(BLOCK);
    expect(pasteSignBlockOf("pastes/0")).toBeNull();
  });
});
