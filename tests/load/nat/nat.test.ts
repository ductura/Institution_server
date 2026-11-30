// SRV-NAT-PROBA: what the default limits do to a classroom behind one address.
// Virtual clock, no network. Limits are NOT changed: this measures and pins
// the current behaviour (docs/nalazi/srv-nat-proba.md). Expected numbers are
// worked out by hand from the defaults (login 30, enroll 300/10, save 1200,
// default 3000 a minute), not read back from the limiter.
import { describe, expect, it } from "vitest";

import { DEFAULT_RATE_LIMITS } from "../../../server/traffic/index.ts";
import {
  burst,
  CLASS_OF_STEP,
  createNatLab,
  loginBurst,
  loginPhased,
  loginUntilAllIn,
  NAT_ADDRESS,
  OTHER_ADDRESS,
  students,
  syncRounds,
  THIRD_ADDRESS,
} from "./nat-model.ts";

describe("the lab itself", () => {
  it("uses documentation addresses only", () => {
    expect([NAT_ADDRESS, OTHER_ADDRESS, THIRD_ADDRESS]).toEqual([
      "192.0.2.10",
      "198.51.100.20",
      "203.0.113.30",
    ]);
  });

  it("puts every step in the class the plan expects", () => {
    expect(CLASS_OF_STEP).toEqual({
      login: "login",
      callback: "login",
      enroll: "enroll",
      open: "default",
      save: "save",
      submit: "default",
    });
  });

  it("refuses at the default threshold, so the scenarios below can fail", async () => {
    const lab = createNatLab();
    const [only] = students(1);
    const sent = await burst(lab, "open", [only!], DEFAULT_RATE_LIMITS.default.perAccount! + 1);
    expect(sent.allowed).toBe(300);
    expect(sent.perAccount).toBe(1);
  });
});

describe("login (30 a minute per address, two tokens a login)", () => {
  it("a class of 30 does not get in at once: 15 enter, 15 get 429 per address", async () => {
    const lab = createNatLab();
    const { admitted, refusedAt } = await loginBurst(lab, students(30));
    expect(admitted).toBe(15);
    expect(refusedAt.refused).toBe(15);
    expect(refusedAt.perAddress).toBe(15);
    expect(refusedAt.maxRetryAfter).toBe(2);
  });

  it("simultaneous entry (all logins before any callback): 30 logins pass, all 30 callbacks get 429", async () => {
    const lab = createNatLab();
    const { starts, callbacks } = await loginPhased(lab, students(30));
    // Worst ordering: the 30 starts empty the address bucket, no callback fits.
    expect(starts.allowed).toBe(30);
    expect(callbacks.allowed).toBe(0);
    expect(callbacks.perAddress).toBe(30);
  });

  it("300 students need about 19 minutes to log in", async () => {
    const lab = createNatLab();
    const seconds = await loginUntilAllIn(lab, students(300));
    // (300 - 15) logins at 4 s each; Retry-After rounds up to whole seconds.
    expect(seconds).toBeGreaterThanOrEqual(1140);
    expect(seconds).toBeLessThanOrEqual(1160);
  });

  it("another address is not touched while the classroom address is empty", async () => {
    const lab = createNatLab();
    await loginBurst(lab, students(30));
    expect((await lab.send("login", null, NAT_ADDRESS)).allowed).toBe(false);
    expect((await lab.send("login", null, OTHER_ADDRESS)).allowed).toBe(true);
    expect((await lab.send("login", null, THIRD_ADDRESS)).allowed).toBe(true);
  });
});

describe("enrolment (300 a minute per address, 10 per account)", () => {
  it("300 students enter their code in one minute without a 429", async () => {
    const lab = createNatLab();
    const tally = await burst(lab, "enroll", students(300));
    expect(tally.allowed).toBe(300);
    expect(tally.refused).toBe(0);
  });

  it("the 301st student of an address gets 429 per address", async () => {
    const lab = createNatLab();
    const tally = await burst(lab, "enroll", students(301));
    expect(tally.allowed).toBe(300);
    expect(tally.perAddress).toBe(1);
  });

  it("one student guessing is stopped per account at the 11th try, the rest are unaffected", async () => {
    const lab = createNatLab();
    const [guesser, other] = students(2);
    const tally = await burst(lab, "enroll", [guesser!], 11);
    expect(tally.allowed).toBe(10);
    expect(tally.perAccount).toBe(1);
    expect((await lab.send("enroll", other!)).allowed).toBe(true);
  });
});

describe("sync, saves (1200 a minute per address, 20 a second)", () => {
  it("300 students every 15 s: nobody is refused", async () => {
    const lab = createNatLab();
    const { bursts } = await syncRounds(lab, students(300), 15, 4);
    expect(bursts.map((b) => b.refused)).toEqual([0, 0, 0, 0]);
  });

  it("1000 students every 30 s: the second burst loses 200, then 400 each burst", async () => {
    const lab = createNatLab();
    const { bursts } = await syncRounds(lab, students(1000), 30, 4);
    // 1200 - 1000 = 200 left, +600 refill = 800 -> 200 refused;
    // 0 left, +600 refill -> 400 refused, and so on.
    expect(bursts.map((b) => b.refused)).toEqual([0, 200, 400, 400]);
    expect(bursts.slice(1).every((b) => b.perAddress === b.refused)).toBe(true);
  });

  it("2000 students every 15 s: 800 refused at once, then 1700 each burst", async () => {
    const lab = createNatLab();
    const { bursts } = await syncRounds(lab, students(2000), 15, 3);
    // 1200 pass of 2000; refill 300 in 15 s -> 1700 refused.
    expect(bursts.map((b) => b.refused)).toEqual([800, 1700, 1700]);
  });

  it("the per-account quota is never the one that bites for a student saving every 15 s", async () => {
    const lab = createNatLab();
    const [one] = students(1);
    const minute = await syncRounds(lab, [one!], 15, 4);
    expect(minute.bursts.every((b) => b.refused === 0)).toBe(true);
  });
});

describe("opening and submitting (default class, 3000 a minute per address)", () => {
  it("start of class, 300 students × 20 opening requests (6000): 3000 pass, 3000 get 429", async () => {
    const lab = createNatLab();
    const tally = await burst(lab, "open", students(300), 20);
    expect(tally.allowed).toBe(3000);
    expect(tally.perAddress).toBe(3000);
    expect(tally.perAccount).toBe(0);
  });

  it("300 students, 5 requests each at the deadline (1500): all pass", async () => {
    const lab = createNatLab();
    const tally = await burst(lab, "submit", students(300), 5);
    expect(tally.refused).toBe(0);
  });

  it("1000 students, 5 requests each at the deadline (5000): 2000 get 429", async () => {
    const lab = createNatLab();
    const group = students(1000);
    const tally = await burst(lab, "submit", group, 5);
    expect(tally.allowed).toBe(3000);
    expect(tally.perAddress).toBe(2000);
    expect(tally.maxRetryAfter).toBe(1);
  });

  it("the whole flow of a class of 30 (login, enrol, open, save, submit) passes except the login burst", async () => {
    const lab = createNatLab();
    const group = students(30);
    await loginUntilAllIn(lab, group);
    const flow = [
      await burst(lab, "enroll", group),
      await burst(lab, "open", group, 20),
      await burst(lab, "save", group),
      await burst(lab, "submit", group),
    ];
    expect(flow.map((t) => t.refused)).toEqual([0, 0, 0, 0]);
  });

  it("a deadline burst of one classroom address leaves another address alone", async () => {
    const lab = createNatLab();
    await burst(lab, "submit", students(1000), 5);
    expect((await lab.send("submit", students(1)[0]!, NAT_ADDRESS)).allowed).toBe(false);
    expect((await lab.send("submit", students(1)[0]!, OTHER_ADDRESS)).allowed).toBe(true);
  });
});
