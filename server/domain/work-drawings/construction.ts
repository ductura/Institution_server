// R-108, R-109, TEH-35. Internal model for explicit construction records only.
// Not a file reader or an inference about the contents of existing drawings.
import { WORK_DRAWING_MAX_VERSIONS } from "./file-type.ts";

type Point = { readonly x: number; readonly y: number };
type Definition = { readonly id: string; readonly intent: string } & (
  | ({ readonly kind: "free" } & Point)
  | { readonly kind: "midpoint"; readonly a: string; readonly b: string }
  | { readonly kind: "imported" }
);
type Move = { readonly kind: "move"; readonly id: string } & Point;
type Step = Definition | Move | { readonly kind: "suppress" | "restore"; readonly id: string };
type Version = {
  readonly drawingId: string;
  readonly version: number;
  readonly steps: readonly Step[];
};
type State = { readonly definition: Definition; readonly suppressed: boolean };
type Feature = {
  readonly id: string;
  readonly intent: string;
  readonly kind: Definition["kind"];
  readonly dependsOn: readonly string[];
  readonly status: "active" | "suppressed" | "blocked" | "without_recipe";
  readonly point: Point | null;
};

const label = (s: string) => typeof s === "string" && s.length > 0 && s === s.trim();
const finite = (point: Point) => Number.isFinite(point.x) && Number.isFinite(point.y);
const mean = (a: number, b: number) => (Number.isFinite(a + b) ? (a + b) / 2 : a / 2 + b / 2);

// References only target existing points. Creation order is therefore a
// topological order, independent of coordinates, labels or array positions.
function regenerate(states: ReadonlyMap<string, State>) {
  const features = new Map<string, Feature>();
  for (const [id, { definition, suppressed }] of states) {
    const { intent, kind } = definition;
    const dependsOn = definition.kind === "midpoint" ? [definition.a, definition.b] : [];
    let status: Feature["status"] = "active";
    let point: Point | null = null;
    if (suppressed) status = "suppressed";
    else if (definition.kind === "imported") status = "without_recipe";
    else if (definition.kind === "free") point = { x: definition.x, y: definition.y };
    else {
      const a = features.get(definition.a)?.point;
      const b = features.get(definition.b)?.point;
      if (a && b) point = { x: mean(a.x, b.x), y: mean(a.y, b.y) };
      else status = "blocked";
    }
    features.set(id, { id, intent, kind, dependsOn, status, point });
  }
  return features;
}

function apply(states: Map<string, State>, current: ReadonlyMap<string, Feature>, step: Step) {
  if (!step || !label(step.id)) return false;
  const { id } = step;
  const old = states.get(id);
  switch (step.kind) {
    case "move":
      if (old?.definition.kind !== "free" || old.suppressed || !finite(step)) return false;
      states.set(id, { ...old, definition: { ...old.definition, x: step.x, y: step.y } });
      return true;
    case "suppress":
    case "restore":
      if (!old || old.suppressed === (step.kind === "suppress")) return false;
      states.set(id, { ...old, suppressed: !old.suppressed });
      return true;
    case "free":
    case "midpoint":
    case "imported":
      if (old || !label(step.intent)) return false;
      if (step.kind === "free" && !finite(step)) return false;
      if (
        step.kind === "midpoint" &&
        (step.a === step.b || !current.get(step.a)?.point || !current.get(step.b)?.point)
      )
        return false;
      const { intent, kind } = step;
      // Retain only the operation's fields. An import has no executable recipe.
      const definition: Definition =
        kind === "free"
          ? { kind, id, intent, x: step.x, y: step.y }
          : kind === "midpoint"
            ? { kind, id, intent, a: step.a, b: step.b }
            : { kind, id, intent };
      states.set(id, { definition, suppressed: false });
      return true;
    default:
      return false;
  }
}

/** A missing version makes the entire trajectory unknown. No interpolation. */
export function replayConstruction(
  drawingId: string,
  versions: readonly Version[],
  trackedId: string,
) {
  if (
    !label(drawingId) ||
    !label(trackedId) ||
    !Array.isArray(versions) ||
    !versions.length ||
    versions.length > WORK_DRAWING_MAX_VERSIONS
  )
    return null;
  const states = new Map<string, State>();
  const trace: { version: number; step: number; feature: Feature | null }[] = [];
  let current = regenerate(states);
  for (const [index, version] of versions.entries()) {
    if (
      !version ||
      version.drawingId !== drawingId ||
      version.version !== index + 1 ||
      !Array.isArray(version.steps) ||
      !version.steps.length
    )
      return null;
    for (const [offset, step] of version.steps.entries()) {
      if (!apply(states, current, step)) return null;
      current = regenerate(states);
      trace.push({
        version: version.version,
        step: offset + 1,
        feature: current.get(trackedId) ?? null,
      });
    }
  }
  // One independent trial at the last recorded version. No trial is an edit.
  const trial = (id: string, point: Point) => {
    const copy = new Map(states);
    if (!apply(copy, current, { kind: "move", id, x: point.x, y: point.y })) return null;
    return [...regenerate(copy).values()];
  };
  return { trace, features: [...current.values()], trial };
}
