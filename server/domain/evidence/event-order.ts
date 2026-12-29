// Local model only. One reading object per authorised snapshot, never shared
// between works, revisions, sessions or readers. Its owner checks every point
// and direct dependency before use, and permanently invalidates it on close.
// Neither a receipt sequence nor a timestamp is a dependency.
export type Reading = {
  readonly role: "student" | "teacher";
  readonly revision: number;
  readonly complete: boolean;
  readonly current: () => boolean;
};

const kinds = ["change", "paragraph", "comment", "citation", "declaration"] as const;
export type EventPoint = {
  readonly reading: Reading;
  /** Opaque handle within this reading. Its magnitude has no meaning. */
  readonly slot: number;
  readonly kind: (typeof kinds)[number];
};

type Link = readonly [EventPoint, EventPoint];
type Links = ReadonlyMap<EventPoint, ReadonlySet<EventPoint>>;

// Check the entire graph, even components outside the requested pair. Do not
// expose a linear ordering of unrelated events. Iterative for long histories.
function hasCycle(edges: Links, incoming: Map<EventPoint, number>): boolean {
  const ready: EventPoint[] = [];
  for (const [node, degree] of incoming) if (degree === 0) ready.push(node);
  let visited = 0;
  while (ready.length) {
    const node = ready.pop()!;
    visited++;
    for (const next of edges.get(node)!) {
      const remaining = incoming.get(next)! - 1;
      incoming.set(next, remaining);
      if (remaining === 0) ready.push(next);
    }
  }
  return visited !== edges.size;
}

function reaches(edges: Links, from: EventPoint, to: EventPoint): boolean {
  const seen = new Set([from]);
  for (const node of seen) {
    for (const next of edges.get(node)!) {
      if (next === to) return true;
      seen.add(next);
    }
  }
  return false;
}

/** R-77 / R-89. Only explicit, independently verified predecessor links.
 * A paragraph point identifies exactly one state, not just a paragraph name.
 * Unknown order carries no assertion of simultaneity, independence or conflict.
 * Missing, hidden or inconsistent input makes the entire reading unavailable.
 */
export function eventOrder(
  reading: Reading,
  points: readonly EventPoint[],
  links: readonly Link[],
) {
  if (!reading || !Array.isArray(points) || !Array.isArray(links)) return null;
  const { role, revision, current } = reading;
  if (
    (role !== "teacher" && role !== "student") ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof current !== "function"
  )
    return null;
  let closed = false;
  function active() {
    if (closed) return false;
    try {
      closed =
        current() !== true ||
        reading.complete !== true ||
        role !== reading.role ||
        revision !== reading.revision ||
        current !== reading.current;
    } catch {
      closed = true;
    }
    return !closed;
  }
  if (!active()) return null;

  const edges = new Map<EventPoint, Set<EventPoint>>();
  const incoming = new Map<EventPoint, number>();
  const slots = new Map<number, EventPoint>();
  const types = new Map<EventPoint, EventPoint["kind"]>();
  for (const point of points) {
    if (
      !point ||
      point.reading !== reading ||
      !Number.isSafeInteger(point.slot) ||
      point.slot < 0 ||
      slots.has(point.slot) ||
      !kinds.includes(point.kind)
    )
      return null;
    slots.set(point.slot, point);
    types.set(point, point.kind);
    edges.set(point, new Set());
    incoming.set(point, 0);
  }
  for (const link of links) {
    if (!Array.isArray(link) || link.length !== 2) return null;
    const [from, to] = link;
    const adjacent = edges.get(from);
    if (!adjacent || !edges.has(to) || adjacent.has(to)) return null;
    adjacent.add(to);
    incoming.set(to, incoming.get(to)! + 1);
  }
  const cycle = hasCycle(edges, incoming);
  if (!active()) return null;
  if (cycle) return { kind: "cycle" } as const;

  function compare(a: EventPoint, b: EventPoint) {
    if (!active() || a === b || !edges.has(a) || !edges.has(b)) return null;
    for (const [slot, point] of slots) {
      if (point.slot !== slot || point.reading !== reading || types.get(point) !== point.kind) {
        closed = true;
        return null;
      }
    }
    if (reaches(edges, a, b)) return "before";
    if (reaches(edges, b, a)) return "after";
    return "unknown";
  }

  function paragraphLink(source: EventPoint, target: EventPoint) {
    if (compare(source, target) !== "before" || target.kind !== "paragraph") return null;
    return source.kind === "comment" || source.kind === "citation" || source.kind === "declaration"
      ? "linked"
      : null;
  }
  return { kind: "ok", compare, paragraphLink } as const;
}
