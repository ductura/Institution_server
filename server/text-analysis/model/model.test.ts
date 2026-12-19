import { describe, expect, it } from "vitest";

import {
  bestRole,
  checkWeights,
  predictBlockRoles,
  ROLE_LABELS,
  ROLE_MODEL_V1,
  sentenceFeatures,
  type RoleWeights,
} from "./index.ts";

// Invented sentences only (docs/CODE_STYLE.md: no real works).
const BLOCK = [
  "Cilj je ovog rada opisati navike čitanja odraslih u gradu.",
  "Podaci su prikupljeni anketom među 300 korisnika knjižnice.",
  "Rezultati pokazuju da 40 % ispitanika čita svaki tjedan.",
  "Zaključuje se da knjižnice trebaju više programa za odrasle.",
];

const zeros = () => ROLE_LABELS.map(() => 0);
const toy = (weights: Record<string, number[]>): RoleWeights => ({
  version: "proba",
  labels: ROLE_LABELS,
  weights,
});

describe("sentenceFeatures", () => {
  it("reads words, place, numbers, references and the role before, in a fixed order", () => {
    const f = sentenceFeatures(
      { text: "Prema ranijem radu (Izmislić, 2019) udio je 12 %.", index: 2, count: 3 },
      "metoda",
    );
    expect(f[0]).toBe("bias");
    expect(f).toEqual(
      expect.arrayContaining(["num", "pct", "year", "cit", "pos:last", "prev:metoda", "pos:q2"]),
    );
    expect(f).not.toContain("pos:first");
    expect(sentenceFeatures({ text: "Uvod", index: 0, count: 1 }, null)).toEqual(
      expect.arrayContaining(["pos:first", "pos:last", "prev:none", "len:xs"]),
    );
    expect(new Set(f).size).toBe(f.length);
  });
  it("names every feature in folded ASCII, whatever letters the sentence has", () => {
    const f = sentenceFeatures({ text: "Đačka čađa žuti šećer.", index: 0, count: 1 }, null);
    for (const name of f) expect(name).toMatch(/^[\x20-\x7e]+$/u);
  });
});

describe("bestRole and checkWeights", () => {
  it("sums the weights of known features, ignores unknown ones and gives a tie to the earlier role", () => {
    const row = zeros();
    row[3] = 2;
    row[7] = 1;
    expect(bestRole(toy({ a: row }), ["a", "nepoznato"])).toBe("rezultat");
    expect(bestRole(toy({}), ["a"])).toBe("teza");
  });
  it("refuses weights for other labels or with a number that is not finite", () => {
    expect(() => checkWeights({ ...toy({}), labels: ["teza"] })).toThrow();
    const bad = zeros();
    bad[0] = Number.NaN;
    expect(() => checkWeights(toy({ a: bad }))).toThrow();
    expect(() => checkWeights(toy({ a: [1] }))).toThrow();
  });
  it("does not read a feature named like an Object property as a weight row", () => {
    expect(bestRole(toy({}), ["constructor", "toString", "__proto__"])).toBe("teza");
  });
});

describe("ROLE_MODEL_V1", () => {
  it("is version raz-uloge-v1 over the roles of ROLE_LABELS", () => {
    expect(ROLE_MODEL_V1.version).toBe("raz-uloge-v1");
    expect(ROLE_MODEL_V1.labels).toEqual(ROLE_LABELS);
    expect(Object.keys(ROLE_MODEL_V1.weights).length).toBeGreaterThan(1000);
  });
  it("gives the same roles for the same block every time", () => {
    const first = predictBlockRoles(ROLE_MODEL_V1, BLOCK);
    for (let i = 0; i < 3; i++) expect(predictBlockRoles(ROLE_MODEL_V1, [...BLOCK])).toEqual(first);
  });
  it("names the roles of a plain invented abstract and only a role per sentence", () => {
    // Pinned output of v1: a change of the weights file shows here.
    expect(predictBlockRoles(ROLE_MODEL_V1, BLOCK)).toEqual({
      version: "raz-uloge-v1",
      roles: ["teza", "metoda", "rezultat", "zakljucak"],
    });
    expect(predictBlockRoles(ROLE_MODEL_V1, [])).toEqual({ version: "raz-uloge-v1", roles: [] });
  });
});
