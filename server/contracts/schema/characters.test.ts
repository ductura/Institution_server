import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import { characters } from "./characters.ts";

describe("characters", () => {
  const schema = characters(1, 3);

  it.each([
    ["a", true],
    ["abc", true],
    ["😀😀😀", true],
    ["", false],
    ["abcd", false],
    ["😀😀😀😀", false],
    ["😀abc", false],
    [3, false],
    [null, false],
  ])("counts characters, not UTF-16 units: %j is %s", (value, valid) => {
    expect(Value.Check(schema, value)).toBe(valid);
  });

  it("counts the lower limit in characters too", () => {
    expect(Value.Check(characters(2, 3), "😀")).toBe(false);
    expect(Value.Check(characters(2, 3), "😀a")).toBe(true);
  });

  it("publishes the same schema as Type.String", () => {
    const published = JSON.stringify(Type.String({ minLength: 1, maxLength: 3 }));
    expect(JSON.parse(JSON.stringify(schema))).toEqual(JSON.parse(published));
  });
});
