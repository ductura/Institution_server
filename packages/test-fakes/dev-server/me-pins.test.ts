// SRV-ME-PINS on the dev fake server (F-01..F-03): the list keeps any Unicode
// label of the domain's rule, a refused list answers the real route's 422 code
// in the domain's order and changes nothing, and each account keeps its own
// list. All values are invented.
import { describe, expect, it } from "vitest";

import { createState } from "./index.ts";
import { send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const PATH = "/api/v1/me/pins";
const ASTRAL = "\u{1D49C}";
const place = (n: number) => ({ href: `/mjesto-${n}`, label: `Mjesto ${n}` });

const put = (state: ReturnType<typeof createState>, headers: object, body: unknown) =>
  send(state, PATH, { method: "PUT", headers: headers as Record<string, string>, body });
const code = (answer: { json: unknown }) => (answer.json as { code?: string }).code;

describe("me.pins on the dev fake server", () => {
  it("F-01: keeps Unicode labels of up to 60 code points, as sent", async () => {
    const state = createState();
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const pins = [
      { href: "/kolegiji", label: ASTRAL.repeat(60) },
      { href: "/radovi", label: "é".repeat(30) },
      { href: "/mjesto", label: "مكان" },
    ];
    const written = await put(state, student, { pins });
    expect([written.status, written.json]).toEqual([200, { pins }]);
    expect((await send(state, PATH, { headers: student })).json).toEqual({ pins });
  });

  it("F-02: answers the domain's code in its order, and a refusal changes nothing", async () => {
    const state = createState();
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    const kept = [place(1)];
    expect((await put(state, student, { pins: kept })).status).toBe(200);
    const five = [1, 2, 3, 4, 5].map(place);
    for (const [body, expected] of [
      [{ pins: [...five, { href: "//x", label: "" }] }, "too_many_pins"],
      [{ pins: [{ href: "//x", label: "" }] }, "invalid_pin_href"],
      [{ pins: [place(1), { href: "/x", label: ASTRAL.repeat(61) }] }, "invalid_pin_label"],
      [{ pins: [{ href: "/x", label: "‏Kolegiji" }] }, "invalid_pin_label"],
      [{ pins: [{ href: "/x", label: "؜" }] }, "invalid_pin_label"],
      [{ pins: [{ href: "/x", label: "Kolegiji\ud800" }] }, "invalid_pin_label"],
      [{ pins: [{ ...place(1), icon: "x" }] }, "invalid_input"],
    ] as const) {
      const refused = await put(state, student, body);
      expect([refused.status, code(refused)]).toEqual([422, expected]);
    }
    expect((await send(state, PATH, { headers: student })).json).toEqual({ pins: kept });
  });

  it("F-03: each account reads and writes only its own list", async () => {
    const state = createState();
    const a = { ...(await signIn(state, "student")), ...ORIGIN };
    const b = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    expect((await put(state, a, { pins: [place(1)] })).status).toBe(200);
    expect((await send(state, PATH, { headers: b })).json).toEqual({ pins: [] });
    expect((await put(state, b, { pins: [place(2), place(3)] })).status).toBe(200);
    expect((await send(state, PATH, { headers: a })).json).toEqual({ pins: [place(1)] });
    expect((await send(state, PATH, { headers: b })).json).toEqual({
      pins: [place(2), place(3)],
    });
  });
});
