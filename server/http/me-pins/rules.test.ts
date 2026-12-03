// The rule of a list of pinned places (SRV-ME-PINS): the domain's, the
// contract's and the database's are the same rule. Here, because only http may
// import both contracts and profile (docs/server-map.md §2). All values are invented.
import { readdirSync, readFileSync } from "node:fs";

import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import {
  MePins,
  PIN_HREF_MAX_LENGTH,
  PIN_HREF_PATTERN,
  PIN_LABEL_MAX_LENGTH,
  PINS_MAX_ITEMS,
} from "../../contracts/index.ts";
import {
  isPinHref,
  PIN_HREF_MAX,
  PIN_HREF_SOURCE,
  PIN_LABEL_MAX,
  PINS_MAX,
} from "../../profile/index.ts";

const MIGRATIONS = new URL("../../../db/main/migrations/", import.meta.url);
const migration = readFileSync(
  new URL(
    readdirSync(MIGRATIONS).find((f) => f.endsWith("_me_pins.sql"))!,
    MIGRATIONS,
  ),
  "utf8",
);

describe("one rule in three places", () => {
  it("holds the limits and the href pattern of the contract", () => {
    expect([PINS_MAX, PIN_HREF_MAX, PIN_LABEL_MAX, PIN_HREF_SOURCE]).toEqual([
      PINS_MAX_ITEMS,
      PIN_HREF_MAX_LENGTH,
      PIN_LABEL_MAX_LENGTH,
      PIN_HREF_PATTERN,
    ]);
  });

  it("holds the limits and the href pattern of the migration", () => {
    expect(migration).toContain(`p_href ~ '${PIN_HREF_SOURCE.replaceAll("'", "''")}'`);
    expect(migration).toContain(`char_length(p_href) BETWEEN 1 AND ${PIN_HREF_MAX}`);
    expect(migration).toContain(`char_length(p_label) BETWEEN 1 AND ${PIN_LABEL_MAX}`);
    expect(migration).toContain(`jsonb_array_length(p_value) > ${PINS_MAX}`);
    expect(migration).toContain("'//'");
  });

  it.each([
    "/kolegiji",
    "/radovi/izmisljeni-rad-0001?tab=plan#poglavlje-2",
    "/a%20b",
    "/",
    "//izmisljeno.example.invalid",
    "/a//b",
    "https://izmisljeno.example.invalid/x",
    "javascript:x",
    "/\\izmisljeno.example.invalid",
    "/\tx",
    "/a%2",
    "kolegiji",
    "",
    "/" + "a".repeat(255),
    "/" + "a".repeat(256),
  ])("domain and contract agree on href %j", (href) => {
    const body = { pins: [{ href, label: "Mjesto" }] };
    // The contract cannot say '//' (no look-ahead); the domain refuses it on top.
    const contract = Value.Check(MePins, body) && !href.includes("//");
    expect(isPinHref(href)).toBe(contract);
  });
});
