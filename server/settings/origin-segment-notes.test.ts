// ED-POB-37: the setting of the ranges of notes. Off unless exactly "on"; any
// other value is a startup problem that names the variable and not its value.
import { describe, expect, it } from "vitest";

import { originSegmentNotes, originSegmentNotesProblems } from "./origin-segment-notes.ts";

const NAME = "ORIGIN_SEGMENT_NOTES";

describe("origin segment notes setting", () => {
  it.each([
    [{}, false],
    [{ [NAME]: "off" }, false],
    [{ [NAME]: "on" }, true],
    [Object.create({ [NAME]: "on" }) as Record<string, string>, false],
  ])("%j is %s without a problem", (env, on) => {
    expect(originSegmentNotes(env)).toBe(on);
    expect(originSegmentNotesProblems(env)).toEqual([]);
  });

  it.each(["", "ON", "true", "1", " on"])("%j is off and a startup problem", (value) => {
    expect(originSegmentNotes({ [NAME]: value })).toBe(false);
    expect(originSegmentNotesProblems({ [NAME]: value })).toEqual([
      `${NAME} is neither on nor off`,
    ]);
  });

  it("refuses a getter without calling it", () => {
    let called = false;
    const env = Object.defineProperty({}, NAME, {
      get() {
        called = true;
        return "on";
      },
    }) as Record<string, string>;
    expect(originSegmentNotes(env)).toBe(false);
    expect(originSegmentNotesProblems(env)).toHaveLength(1);
    expect(called).toBe(false);
  });
});
