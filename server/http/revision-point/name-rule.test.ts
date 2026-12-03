// The name of a saved point has one rule in four places: the contract's
// pattern (what the adapter checks with Value.Check), isPointName (the port,
// and the versions reader, which drops a row it refuses), the table's check
// and app.record_revision_point (db/main/tests/311). Here the first two agree
// on every name but NFC, which a pattern cannot say: a name the contract takes
// and the port refuses is 422, never a kept row the versions list would answer
// 503 for. Every name is invented.
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import { isPointName } from "../../database/index.ts";

const BODY = ROUTES.find((route) => route.id === "work.checkpoints.post")?.request.body;

describe("the name of a saved point", () => {
  it.each([
    ["Prije preslagivanja Analize", true],
    ["Uvod i analiza", true],
    ["\u{1F600}".repeat(80), true],
    ["\u{1F600}".repeat(81), false],
    ["", false],
    [" Uvod", false],
    [" Uvod", false],
    ["Uvod ", false],
    ["　Uvod", false],
    ["Uvod ", false],
    ["Uvod﻿", false],
    ["Uvod\u0085", false],
    ["Uvod\u0007", false],
    ["Uvod ‪analiza", false],
    ["Uvod ‮analiza", false],
    ["Uvod ⁦analiza⁩", false],
    ["Uvod\uD800", false],
  ])("the contract and the port agree on %j", (name, accepted) => {
    expect(BODY).toBeDefined();
    expect(Value.Check(BODY!, { name })).toBe(accepted);
    expect(isPointName(name)).toBe(accepted);
  });

  it("refuses a name not in NFC in the port, which the pattern cannot", () => {
    const name = "Pocetak é";
    expect(Value.Check(BODY!, { name })).toBe(true);
    expect(isPointName(name)).toBe(false);
    expect(isPointName(name.normalize("NFC"))).toBe(true);
  });
});
