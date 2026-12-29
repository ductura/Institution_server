import { describe, expect, it } from "vitest";

import { replayConstruction } from "./construction.ts";
import { WORK_DRAWING_MAX_VERSIONS } from "./file-type.ts";

type Version = Parameters<typeof replayConstruction>[1][number];
type Step = Version["steps"][number];
const version = (version: number, ...steps: Step[]): Version => ({
  drawingId: "drawing",
  version,
  steps,
});
const free = (id: string, x: number, y: number): Step => ({
  kind: "free",
  id,
  x,
  y,
  intent: "endpoint",
});
const move = (id: string, x: number, y: number): Step => ({ kind: "move", id, x, y });
const middle = (id: string, a: string, b: string): Step => ({
  kind: "midpoint",
  id,
  a,
  b,
  intent: "bisect",
});
const start = version(
  1,
  free("A", 0, 0),
  free("B", 8, 4),
  middle("M", "A", "B"),
  middle("Q", "A", "M"),
);
const show = (versions: readonly Version[], id = "Q") =>
  replayConstruction("drawing", versions, id);

describe("construction from explicit identities and operations", () => {
  it("observes only recorded positions and recomputes indirect dependencies", () => {
    const replay = show([start, version(2, move("B", -8, 12)), version(3, move("A", 4, 0))]);
    expect(
      replay?.trace.map(({ version, step, feature }) => [version, step, feature?.point]),
    ).toEqual([
      [1, 1, undefined],
      [1, 2, undefined],
      [1, 3, undefined],
      [1, 4, { x: 2, y: 1 }],
      [2, 1, { x: -2, y: 3 }],
      [3, 1, { x: 1, y: 3 }],
    ]);
    expect(replay?.features[3]).toMatchObject({ id: "Q", dependsOn: ["A", "M"], intent: "bisect" });
  });

  it("does not merge coincident inputs or infer identity from the same label", () => {
    const replay = show(
      [version(1, free("A", 1, 1), free("B", 1, 1)), version(2, move("B", 3, 5))],
      "A",
    );
    expect(replay?.trace.map((row) => row.feature?.point)).toEqual(Array(3).fill({ x: 1, y: 1 }));
    expect(replay?.features[1]?.point).toEqual({ x: 3, y: 5 });
  });

  it("invalidates hidden descendants until all required inputs are restored", () => {
    const replay = show([
      start,
      version(2, { kind: "suppress", id: "A" }, { kind: "suppress", id: "M" }),
      version(3, move("B", 12, 4), { kind: "restore", id: "A" }),
      version(4, { kind: "restore", id: "M" }),
    ]);
    expect(replay?.trace.slice(4, 8).map((row) => row.feature?.status)).toEqual(
      Array(4).fill("blocked"),
    );
    expect(replay?.trace.slice(4, 8).every((row) => row.feature?.point === null)).toBe(true);
    expect(replay?.features[3]?.point).toEqual({ x: 3, y: 1 });
  });

  it("isolates each drag trial from both history and other trials", () => {
    const replay = show([start])!;
    expect(replay.trial("A", { x: 4, y: 8 })?.[3]?.point).toEqual({ x: 5, y: 7 });
    expect(replay.trial("B", { x: 4, y: 8 })?.[3]?.point).toEqual({ x: 1, y: 2 });
    expect(replay.trial("M", { x: 1, y: 2 })).toBeNull();
    expect(replay.trial("A", { x: NaN, y: 2 })).toBeNull();
    expect(replay.features[3]?.point).toEqual({ x: 2, y: 1 });
    expect(replay.trace.at(-1)?.feature?.point).toEqual({ x: 2, y: 1 });
  });

  it("retains a marker only for imports, without following a file or executing a recipe", () => {
    const imported = {
      kind: "imported",
      id: "shape",
      intent: "outline",
      get payload(): never {
        throw new Error("An attachment was read");
      },
    } as const;
    const source = version(1, imported, free("A", 2, 1));
    expect(show([source], "shape")?.features[0]).toEqual({
      id: "shape",
      intent: "outline",
      kind: "imported",
      status: "without_recipe",
      dependsOn: [],
      point: null,
    });
    expect(show([source, version(2, middle("M", "A", "shape"))])).toBeNull();
    expect(show([source], "shape")?.trial("shape", { x: 1, y: 2 })).toBeNull();
  });

  it.each([
    { name: "gap", history: [start, version(3, move("A", 1, 2))] },
    { name: "duplicate version", history: [start, start] },
    {
      name: "other drawing",
      history: [start, { ...version(2, move("A", 1, 2)), drawingId: "another" }],
    },
    { name: "empty version", history: [start, version(2)] },
    { name: "reused identity", history: [start, version(2, free("M", 2, 2))] },
    { name: "dependent move", history: [start, version(2, move("Q", 2, 2))] },
    { name: "forward reference", history: [version(1, middle("Q", "A", "B"), free("A", 2, 2))] },
    { name: "cycle", history: [start, version(2, middle("X", "A", "X"))] },
    { name: "same input twice", history: [start, version(2, middle("X", "A", "A"))] },
    {
      name: "hidden move",
      history: [start, version(2, { kind: "suppress", id: "A" }, move("A", 3, 3))],
    },
    { name: "invalid position", history: [start, version(2, move("A", 2, Infinity))] },
    { name: "missing intent", history: [version(1, { kind: "imported", id: "I", intent: " " })] },
  ])("returns no partial trajectory for $name", ({ history }) => {
    expect(show(history)).toBeNull();
  });

  it("uses the drawing version bound and avoids overflowing a finite midpoint", () => {
    const max = Number.MAX_VALUE;
    const history = [version(1, free("A", max, 1), free("B", max, 3), middle("M", "A", "B"))];
    for (let i = 2; i <= WORK_DRAWING_MAX_VERSIONS; i++)
      history.push(version(i, move("A", max, i)));
    expect(show(history, "M")?.features[2]?.point?.x).toBe(max);
    expect(show([...history, version(history.length + 1, move("A", 0, 0))])).toBeNull();
  });
});
