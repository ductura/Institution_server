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
  isPinLabel,
  LABEL_VISIBLE,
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

  it("holds the label's refused characters of the migration", () => {
    expect(migration).toContain(
      "p_label !~ '[\\u0001-\\u001F\\u007F-\\u009F\\u061C\\u200E\\u200F\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]'",
    );
  });

  it("holds the label's white space list of the migration", () => {
    expect(migration).toContain(`p_label ~ '${LABEL_VISIBLE.source}'`);
  });

  // A lone surrogate cannot reach PostgreSQL (22P02, a 503): domain and
  // contract both refuse it, so the answer is 422 invalid_pin_label.
  it.each(["Kolegiji\ud800", "\udc00Kolegiji", "Kole\ud800\ud800giji", "\udc00\ud800"])(
    "domain and contract refuse the lone surrogate in %j",
    (label) => {
      expect(isPinLabel(label)).toBe(false);
      expect(Value.Check(MePins, { pins: [{ href: "/kolegiji", label }] })).toBe(false);
    },
  );

  // U-01..U-03: the contract counts the label in code points, as the domain.
  const astral = "\u{1D49C}";
  it.each([
    "a".repeat(59),
    "a".repeat(60),
    "a".repeat(61),
    astral.repeat(59),
    astral.repeat(60),
    astral.repeat(61),
    (astral + "ž").repeat(30),
    (astral + "ž").repeat(30) + astral,
    "é".repeat(30),
    "é".repeat(31),
    "مكان",
    "",
  ])("domain and contract agree on the length of label %#", (label) => {
    const body = { pins: [{ href: "/kolegiji", label }] };
    expect(Value.Check(MePins, body)).toBe(isPinLabel(label));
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
