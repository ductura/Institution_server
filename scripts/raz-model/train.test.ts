import { describe, expect, it } from "vitest";

import { cohenKappa, compact, f1For, train, type Example } from "./logreg.ts";
import { balance, byWork, examplesOf } from "./train.ts";

// Invented features and sentences only.
const toy: Example[] = [
  { features: ["bias", "a"], label: 0, weight: 1 },
  { features: ["bias", "a"], label: 0, weight: 1 },
  { features: ["bias", "b"], label: 1, weight: 1 },
  { features: ["bias", "b"], label: 1, weight: 1 },
  { features: ["bias", "c"], label: 2, weight: 1 },
];
const options = { labels: 3, iterations: 100, rate: 0.5, l2: 0.0001, minCount: 1 };

describe("train", () => {
  it("gives the same weights on every run", () => {
    expect(compact(train(toy, options), 6)).toEqual(compact(train([...toy], options), 6));
  });
  it("learns a separable toy problem", () => {
    const w = train(toy, options);
    const best = (f: string) => {
      const row = w.get(f)!.map((x, k) => x + w.get("bias")![k]!);
      return row.indexOf(Math.max(...row));
    };
    expect([best("a"), best("b"), best("c")]).toEqual([0, 1, 2]);
  });
  it("drops a feature seen fewer times than minCount, but never the bias", () => {
    const w = train(toy, { ...options, minCount: 2 });
    expect([...w.keys()]).toEqual(["a", "b", "bias"]);
  });
});

describe("compact", () => {
  it("rounds weights and drops features whose weights all round to zero", () => {
    const out = compact(
      new Map([
        ["x", [0.12344, -0.00004]],
        ["y", [0.00001, -0.00002]],
      ]),
      3,
    );
    expect(out).toEqual({ x: [0.123, 0] });
    expect(Object.is(out.x![1], -0)).toBe(false);
  });
});

describe("examplesOf and balance", () => {
  const rows = [
    {
      id: "r1#2",
      rad: "r1",
      redni: 2,
      tekst: "Rezultati pokazuju rast.",
      oznaka: "rezultat" as const,
      source: "pravilo:x",
    },
    {
      id: "r1#1",
      rad: "r1",
      redni: 1,
      tekst: "Cilj je rada opisati rast.",
      oznaka: "teza" as const,
      source: "pravilo:x",
    },
    {
      id: "i1#1",
      rad: "i1",
      redni: 1,
      tekst: "Izmišljena rečenica o metodi.",
      oznaka: "metoda" as const,
      source: "izmisljeno",
    },
  ];
  it("never learns from a held sentence, and gives a sentence the label before it as context", () => {
    const examples = examplesOf(byWork(rows), new Set(["r1#1"]));
    expect(examples).toHaveLength(2);
    expect(examples[0]!.features).toContain("prev:teza");
    expect(examples.map((e) => e.weight)).toEqual([1, 3]);
  });
  it("weights rarer labels up and keeps the order", () => {
    const b = balance([...toy, { features: ["bias"], label: 0, weight: 1 }]);
    expect(b[0]!.weight).toBeLessThan(b[4]!.weight);
    expect(b.map((e) => e.label)).toEqual([0, 0, 1, 1, 2, 0]);
  });
});

describe("cohenKappa and f1For", () => {
  it("is 1 on full agreement and 0 at chance", () => {
    expect(cohenKappa(["a", "b"], ["a", "b"])).toBe(1);
    expect(cohenKappa(["a", "a", "b", "b"], ["a", "b", "a", "b"])).toBe(0);
    expect(() => cohenKappa([], [])).toThrow();
  });
  it("counts hits, false alarms and misses", () => {
    expect(f1For("x", ["x", "x", "y", "y"], ["x", "y", "x", "y"])).toMatchObject({
      precision: 0.5,
      recall: 0.5,
      f1: 0.5,
      support: 2,
    });
  });
});
