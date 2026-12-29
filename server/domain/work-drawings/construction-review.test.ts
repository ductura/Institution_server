import { describe, expect, it } from "vitest";
import { canonicalizeJcs } from "../forensics/index.ts";
import { reviewConstruction } from "./construction-review.ts";
import { WORK_DRAWING_MAX_VERSIONS } from "./file-type.ts";

const free = { kind: "free", id: "A", intent: "početak", x: 0, y: 0 };
const second = { ...free, id: "B", intent: "kraj", x: 12 };
const midpoint = { kind: "midpoint", id: "M", intent: "polovište", a: "A", b: "B" };
const imported = { kind: "imported", id: "I", intent: "obris" };
const first = { drawingId: "drawing", version: 1, steps: [free, second, midpoint, imported] };
const later = {
  drawingId: "drawing",
  version: 2,
  steps: [
    { kind: "move", id: "B", x: 20, y: 6 },
    { kind: "suppress", id: "A" },
    { kind: "restore", id: "A" },
  ],
};
const text = canonicalizeJcs([first, later]);
const limits = {
  drawingId: first.drawingId,
  stepsPerVersion: [4, 3],
  maxSteps: 7,
  maxBytes: new TextEncoder().encode(text).length,
};
const inspect = (data = text, over: Partial<typeof limits> = {}) =>
  reviewConstruction(data, { ...limits, ...over }, "M");
const point = { x: 4, y: 2 };

describe("closed construction history", () => {
  it("uses only the selected version and step in a trial and never writes it back", () => {
    const { trace, features, trialAt } = inspect()!;
    expect(trace.map((item) => item.feature?.point)).toEqual([
      undefined,
      undefined,
      { x: 6, y: 0 },
      { x: 6, y: 0 },
      { x: 10, y: 3 },
      null,
      { x: 10, y: 3 },
    ]);
    expect(trialAt(1, 2, "A", point)).toHaveLength(2);
    expect(trialAt(1, 3, "A", point)?.[2]).toMatchObject({
      dependsOn: ["A", "B"],
      point: { x: 8, y: 1 },
    });
    expect(trialAt(2, 1, "A", point)?.[2]?.point).toEqual({ x: 12, y: 4 });
    expect(trialAt(2, 2, "A", point)).toBeNull();
    expect(trialAt(2, 2, "B", point)?.[2]?.status).toBe("blocked");
    expect(trialAt(2, 3, "A", point)?.[2]?.point).toEqual({ x: 12, y: 4 });
    expect(features[2]?.point).toEqual({ x: 10, y: 3 });
    expect(features[3]).toMatchObject({ kind: "imported", status: "without_recipe", point: null });
    expect(trace).toEqual(inspect()?.trace);
  });
  it("refuses a missing input, dependent or imported shape and invalid cuts", () => {
    const { trialAt } = inspect()!;
    for (const id of ["M", "I", "X"]) expect(trialAt(1, 4, id, point)).toBeNull();
    for (const n of [0, -1, 0.5, NaN, Infinity, 5]) {
      expect(trialAt(1, n, "A", point)).toBeNull();
      expect(trialAt(n, 1, "A", point)).toBeNull();
    }
    expect(trialAt(1, 1, "A", { x: Infinity, y: 0 })).toBeNull();
    expect(reviewConstruction(text, limits, "missing")).toBeNull();
  });
  it("requires the independent size, count and drawing bounds, including UTF-8 bytes", () => {
    expect(text.length).toBeLessThan(limits.maxBytes);
    for (const n of [0, -1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(inspect(text, { maxBytes: n })).toBeNull();
      expect(inspect(text, { maxSteps: n })).toBeNull();
      expect(inspect(text, { stepsPerVersion: [n, 3] })).toBeNull();
    }
    expect(inspect(text, { maxBytes: limits.maxBytes - 1 })).toBeNull();
    expect(inspect(text, { maxSteps: 6 })).toBeNull();
    expect(inspect(text, { drawingId: "another" })).toBeNull();
    expect(inspect(text, { stepsPerVersion: [3, 4] })).toBeNull();
    expect(
      inspect(text, { stepsPerVersion: new Array<number>(WORK_DRAWING_MAX_VERSIONS + 1).fill(1) }),
    ).toBeNull();
  });
  it.each([
    "[]",
    "{}",
    "null",
    "[",
    text + " ",
    text.replace('"version":1', '"version":1,"version":1'),
    text.replace('"kind":"restore"', '"kind":"restore","intent":"extra"'),
    text.replace('"id":"A"', '"id":"A","id":"A"'),
    text.replace('"x":0', '"x":1e999'),
    text.replace('"y":0', '"y":-0'),
    text.replace('"id":"A"', '"id":"\\udc00"'),
    canonicalizeJcs([first]),
    canonicalizeJcs([first, { ...later, version: 3 }]),
    canonicalizeJcs([first, { ...later, steps: later.steps.slice(0, 2) }]),
    canonicalizeJcs([
      first,
      { ...later, steps: [...later.steps.slice(0, 2), { kind: "restore", id: "B" }] },
    ]),
    canonicalizeJcs([first, { ...later, drawingId: "another" }]),
    canonicalizeJcs([first, { ...later, owner: "other" }]),
    ...[
      null,
      {},
      [],
      { ...free, id: "X", x: "1" },
      { ...free, id: "X", intent: null },
      { ...free, id: 7 },
      { ...free, id: "X", kind: "toString" },
      { ...imported, recipe: "opaque" },
      { ...imported, ["__proto__"]: {} },
      { ...midpoint, id: "X", a: 4 },
    ].map((step) => canonicalizeJcs([{ ...first, steps: [free, second, midpoint, step] }, later])),
  ])("returns no partial result for invalid record %#", (raw) => {
    expect(inspect(raw, { maxBytes: limits.maxBytes * 2 })).toBeNull();
  });
});
