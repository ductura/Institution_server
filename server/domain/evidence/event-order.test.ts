import { describe, expect, it } from "vitest";
import { eventOrder, type EventPoint, type Reading } from "./event-order.ts";

function scope(role: Reading["role"] = "student") {
  return { role, revision: 3, complete: true, current: () => true };
}
const point = (reading: Reading, slot: number, kind: EventPoint["kind"] = "change") => ({
  reading,
  slot,
  kind,
});

describe.each(["student", "teacher"] as const)("explicit dependencies as %s", (role) => {
  it.each(["comment", "citation", "declaration"] as const)(
    "connects a %s only to a reachable paragraph state",
    (kind) => {
      const reading = scope(role);
      const a = point(reading, 50, kind),
        b = point(reading, 4),
        c = point(reading, 20);
      const p = point(reading, 3, "paragraph"),
        other = point(reading, 2, "paragraph");
      const graph = eventOrder(
        reading,
        [p, c, other, b, a],
        [
          [a, b],
          [a, c],
          [b, p],
          [c, p],
        ],
      );
      if (graph?.kind !== "ok") throw new Error("expected a diamond");
      expect(graph.compare(a, p)).toBe("before");
      expect(graph.compare(p, a)).toBe("after");
      expect(graph.compare(b, c)).toBe("unknown");
      expect(graph.compare(c, b)).toBe("unknown");
      expect(graph.compare(a, a)).toBeNull();
      expect(graph.paragraphLink(a, p)).toBe("linked");
      for (const [from, to] of [
        [a, other],
        [p, a],
        [a, b],
        [c, p],
        [a, { ...p }],
      ] as const) {
        expect(graph.paragraphLink(from, to)).toBeNull();
      }
    },
  );

  it("reports self loops and cycles even in an unrelated component", () => {
    const r = scope(role);
    const a = point(r, 0),
      b = point(r, 1),
      c = point(r, 2),
      d = point(r, 3);
    expect(eventOrder(r, [a], [[a, a]])).toEqual({ kind: "cycle" });
    expect(
      eventOrder(
        r,
        [a, b, c, d],
        [
          [a, b],
          [c, d],
          [d, c],
        ],
      ),
    ).toEqual({ kind: "cycle" });
  });

  it("rejects aliases, missing points, duplicate links and cross-reading data", () => {
    const r = scope(role),
      a = point(r, 0),
      b = point(r, 1),
      c = point(r, 2);
    expect(
      eventOrder(
        r,
        [a, b],
        [
          [a, c],
          [c, b],
        ],
      ),
    ).toBeNull();
    expect(eventOrder(r, [a, b], [[a, { ...b }]])).toBeNull();
    expect(
      eventOrder(
        r,
        [a, b],
        [
          [a, b],
          [a, b],
        ],
      ),
    ).toBeNull();
    for (const invalid of [
      a,
      { ...a },
      point(scope(role), 3),
      point(r, -1),
      point(r, NaN),
      point(r, 1.2),
    ]) {
      expect(eventOrder(r, [a, b, invalid], [[a, b]])).toBeNull();
    }
    for (const invalid of [
      { ...r, revision: 0 },
      { ...r, complete: false },
      { ...r, current: () => false },
    ]) {
      expect(eventOrder(invalid, [], [])).toBeNull();
    }
  });

  it("closes permanently after access failure or an exception", () => {
    for (const failure of [false, true]) {
      let valid = true;
      const reading = {
        ...scope(role),
        current: () => {
          if (!valid && failure) throw new Error("no valid reading");
          return valid;
        },
      };
      const a = point(reading, 1, "comment"),
        p = point(reading, 2, "paragraph");
      const graph = eventOrder(reading, [a, p], [[a, p]]);
      if (graph?.kind !== "ok") throw new Error("expected a link");
      valid = false;
      expect(graph.paragraphLink(a, p)).toBeNull();
      expect(eventOrder(reading, [a, p], [[a, p]])).toBeNull();
      valid = true;
      expect(graph.compare(a, p)).toBeNull();
    }
  });

  it("rejects changes to the reading or a middle point", () => {
    for (const field of ["slot", "kind", "reading", "revision", "role", "complete", "current"]) {
      const r = scope(role);
      const a = point(r, 0, "declaration"),
        b = point(r, 1),
        p = point(r, 2, "paragraph");
      const graph = eventOrder(
        r,
        [a, b, p],
        [
          [a, b],
          [b, p],
        ],
      );
      if (graph?.kind !== "ok") throw new Error("expected a path");
      if (field === "slot") b.slot = 3;
      if (field === "kind") b.kind = "citation";
      if (field === "reading") b.reading = scope(role);
      if (field === "revision") r.revision = 4;
      if (field === "role") r.role = role === "teacher" ? "student" : "teacher";
      if (field === "complete") r.complete = false;
      if (field === "current") r.current = () => true;
      expect(graph.paragraphLink(a, p)).toBeNull();
    }
  });
});

it("checks long chains without recursion", () => {
  const r = scope();
  const points = Array.from({ length: 20000 }, (_, slot) => point(r, slot));
  const graph = eventOrder(
    r,
    points,
    points.slice(1).map((p, i) => [points[i]!, p]),
  );
  if (graph?.kind !== "ok") throw new Error("expected a path");
  expect(graph.compare(points[0]!, points.at(-1)!)).toBe("before");
});
