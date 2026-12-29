import { describe, expect, it } from "vitest";
import { displayDecision } from "./display-rule-review.ts";

type Events = Parameters<typeof displayDecision>[2];
const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const day = 86_400_000;
const scope = { institutionId: id(1), displayId: id(2), version: 1 };
const pin = { ...scope, boundAtMs: 3 };
const proposal = {
  ...scope,
  kind: "propose" as const,
  actorId: id(3),
  atMs: 1,
  proposalId: id(4),
  reason: "Dopuna objašnjenja",
  evidenceRef: "pokus-1",
  card: "Što bilježi zapis",
  notice: "Prikaz je dopunjen.",
  pauseNotice: "Prikaz je privremeno zaustavljen.",
};
const approval = {
  ...scope,
  kind: "approve" as const,
  actorId: id(5),
  atMs: 2,
  proposalId: id(4),
  reason: "Potvrđen pokus",
};
const report = (n: number, atMs: number) => ({
  ...scope,
  kind: "report" as const,
  actorId: id(6),
  atMs,
  caseId: id(n),
});
const confirm = (n: number, atMs: number) => ({
  ...scope,
  kind: "confirm" as const,
  actorId: id(7),
  atMs,
  caseId: id(n),
  evidenceRef: "provjera-" + n,
});
const reviewed = [proposal, approval];
const first = [...reviewed, report(8, day), confirm(8, day), report(9, day + 1)];
const approved = { kind: "approved", version: 1, card: proposal.card, notice: proposal.notice };
const paused = { kind: "paused", version: 1, notice: proposal.pauseNotice };
const view = (events: Events) => displayDecision(pin, 90 * day, events);

describe("a separate decision for each approved presentation", () => {
  it("requires a card, notice and a separate approval of the same proposal", () => {
    expect(view([])).toBeNull();
    expect(view([proposal])).toBeNull();
    expect(view([approval])).toBeNull();
    for (const delta of [
      { limit: 2 },
      { windowMs: 7 * day },
      { limit: 0 },
      { limit: 0.5 },
      { windowMs: -1 },
      { windowMs: Infinity },
      { reason: "" },
      { card: " " },
      { notice: "" },
      { pauseNotice: "" },
      { evidenceRef: "" },
      { displayId: id(11) },
      { institutionId: id(11) },
      { version: 2 },
    ])
      expect(view([{ ...proposal, ...delta }, approval])).toBeNull();
    for (const delta of [
      { actorId: id(3) },
      { reason: "" },
      { proposalId: id(10) },
      { limit: 40 },
      { version: 2 },
      { actorId: [id(3)] as unknown as string },
    ])
      expect(view([proposal, { ...approval, ...delta }])).toBeNull();
    expect(view([proposal, proposal, approval])).toBeNull();
    expect(view([proposal, approval, approval])).toBeNull();
    expect(displayDecision({ ...pin, boundAtMs: 1 }, day, reviewed)).toBeNull();
  });

  it("never counts complaints or retries as independently confirmed errors", () => {
    expect(view([...reviewed, ...Array.from({ length: 100 }, (_, i) => report(i, day))])).toEqual(
      approved,
    );
    expect(view([...first, confirm(8, 2 * day)])).toEqual(paused);
    expect(view([...first, confirm(10, 2 * day)])).toBeNull();
    for (const actorId of [proposal.actorId, approval.actorId, id(6)]) {
      expect(view([...first, { ...confirm(9, 2 * day), actorId }])).toBeNull();
    }
    expect(view([...first, { ...confirm(9, 2 * day), evidenceRef: "" }])).toBeNull();
    expect(view([...first, confirm(9, day)])).toBeNull();
    expect(displayDecision(pin, day, first)).toBeNull();
  });

  it("pauses on the first independent confirmation and never resumes that version", () => {
    const reported = [...reviewed, report(8, day)];
    expect(displayDecision(pin, day, reported)).toEqual(approved);
    const trail = [...reported, confirm(8, day)];
    expect(displayDecision(pin, day, trail)).toEqual(paused);
    expect(view(trail)).toEqual(paused);
    expect(view([...reported, confirm(8, 89 * day)])).toEqual(paused);
    expect(view([...trail, report(9, 2 * day)])).toEqual(paused);
    expect(view([...trail, { ...approval, atMs: 2 * day }])).toBeNull();
    expect(view([...trail, { ...proposal, proposalId: id(12), atMs: 2 * day }])).toBeNull();
    for (const actorId of [proposal.actorId, approval.actorId, id(6)]) {
      expect(view([...reported, { ...confirm(8, day), actorId }])).toBeNull();
    }
  });

  it("returns the same pause to either role and preserves the original journal", () => {
    const trail = Object.freeze([...first, confirm(9, 2 * day)].map((e) => Object.freeze(e)));
    const copy = structuredClone(trail);
    const student = view(trail);
    const teacher = view(trail);
    expect(student).toEqual(paused);
    expect(teacher).toEqual(student);
    expect(Object.isFrozen(student)).toBe(true);
    expect(trail).toEqual(copy);
    expect(JSON.stringify(student)).not.toContain(id(6));
  });

  it("allows only a newly reviewed version and keeps the original version paused", () => {
    const next = { ...proposal, version: 2, proposalId: id(10), atMs: 3 * day };
    const accepted = { ...approval, version: 2, proposalId: id(10), atMs: 4 * day };
    const latest = { ...pin, version: 2, boundAtMs: 5 * day };
    const trail = [...first, next, accepted];
    expect(displayDecision(latest, 6 * day, [...first, next])).toBeNull();
    expect(displayDecision(latest, 6 * day, trail)).toEqual({ ...approved, version: 2 });
    const later = [
      ...trail,
      { ...report(9, 6 * day), version: 2 },
      { ...confirm(9, 6 * day), version: 2 },
    ];
    expect(displayDecision(latest, 6 * day, later)).toEqual({ ...paused, version: 2 });
    expect(view(later)).toEqual(paused);
    expect(view(trail)).toEqual(paused);
    expect(
      displayDecision(latest, 6 * day, [...trail, { ...confirm(9, 6 * day), version: 2 }]),
    ).toBeNull();
    const oldReport = [
      ...reviewed,
      report(8, day),
      next,
      accepted,
      { ...report(8, 5 * day), version: 2 },
    ];
    const corrected = [...oldReport, confirm(8, 6 * day)];
    expect(view(corrected)).toEqual(paused);
    expect(displayDecision(latest, 6 * day, corrected)).toEqual({ ...approved, version: 2 });
    const withdrawn = {
      ...scope,
      kind: "withdraw" as const,
      actorId: id(5),
      atMs: 7 * day,
      reason: "Promjena prikaza",
      notice: "Prikaz je povučen.",
    };
    expect(view([...later, withdrawn])).toEqual({
      kind: "withdrawn",
      version: 1,
      notice: withdrawn.notice,
    });
    expect(view([...later, { ...withdrawn, notice: "" }])).toBeNull();
  });
});
