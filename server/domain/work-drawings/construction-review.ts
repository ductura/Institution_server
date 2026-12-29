// R-108, R-109, TEH-35. An internal, bounded experiment over explicit steps,
// not an attachment reader, a transport format or a source of authority.
import { canonicalizeJcs } from "../forensics/index.ts";
import { hasOnlyKeys, isPlainObject } from "../json/index.ts";
import { replayConstruction } from "./construction.ts";
import { WORK_DRAWING_MAX_VERSIONS } from "./file-type.ts";

type History = Parameters<typeof replayConstruction>[1];
type Step = History[number]["steps"][number];
type Limits = {
  readonly drawingId: string;
  // Independently expected counts, including the last version. Never derive them from the input.
  readonly stepsPerVersion: readonly number[];
  readonly maxBytes: number;
  readonly maxSteps: number;
};

const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const versionFields = new Set(["drawingId", "version", "steps"]);
const operationFields = {
  free: new Set(["kind", "id", "intent", "x", "y"]),
  midpoint: new Set(["kind", "id", "intent", "a", "b"]),
  imported: new Set(["kind", "id", "intent"]),
  move: new Set(["kind", "id", "x", "y"]),
  suppress: new Set(["kind", "id"]),
  restore: new Set(["kind", "id"]),
} satisfies Record<Step["kind"], ReadonlySet<string>>;

function operation(value: unknown): value is Step {
  if (!isPlainObject(value) || typeof value.id !== "string") return false;
  const kind = value.kind;
  if (typeof kind !== "string" || !Object.hasOwn(operationFields, kind)) return false;
  const fields = operationFields[kind as Step["kind"]];
  if (!hasOnlyKeys(value, fields) || Object.keys(value).length !== fields.size) return false;
  for (const field of fields) {
    if (field === "x" || field === "y") {
      if (!Number.isFinite(value[field])) return false;
    } else if (typeof value[field] !== "string") return false;
  }
  return true;
}

function complete(value: unknown, limits: Limits): value is History {
  const { drawingId, stepsPerVersion } = limits;
  if (!Array.isArray(value) || value.length !== stepsPerVersion.length) return false;
  return value.every(
    (version: unknown, index) =>
      isPlainObject(version) &&
      hasOnlyKeys(version, versionFields) &&
      version.drawingId === drawingId &&
      version.version === index + 1 &&
      Array.isArray(version.steps) &&
      version.steps.length === stepsPerVersion[index] &&
      version.steps.every(operation),
  );
}

/** The caller budgets both bytes and work. One replay regenerates at most
 * maxSteps² features. A trial adds at most one more visit per feature.
 * Require canonical input so repeated keys and lossy numeric spellings cannot silently win.
 * Matching counts do not authenticate the content or prove provenance. */
export function reviewConstruction(text: string, limits: Limits, trackedId: string) {
  if (!limits) return null;
  const { drawingId, stepsPerVersion, maxSteps, maxBytes } = limits;
  if (
    !positive(maxSteps) ||
    !positive(maxBytes) ||
    typeof text !== "string" ||
    text.length > maxBytes ||
    !Array.isArray(stepsPerVersion) ||
    !stepsPerVersion.length ||
    stepsPerVersion.length > WORK_DRAWING_MAX_VERSIONS
  )
    return null;
  let left = maxSteps;
  for (const count of stepsPerVersion) {
    if (!positive(count) || count > left) return null;
    left -= count;
  }
  if (new TextEncoder().encode(text).byteLength > maxBytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
    if (!complete(parsed, limits) || canonicalizeJcs(parsed) !== text) return null;
  } catch {
    return null;
  }
  const versions = parsed;
  const replay = replayConstruction(drawingId, versions, trackedId);
  if (!replay || !replay.features.some((feature) => feature.id === trackedId)) return null;

  // Validate the entire record before offering any prefix. Recreate just this
  // cut on demand. A trial never changes a later version or another trial.
  function trialAt(version: number, step: number, id: string, point: { x: number; y: number }) {
    if (!positive(version) || !positive(step) || !point) return null;
    const cut = versions[version - 1];
    if (!cut || step > cut.steps.length) return null;
    const prefix = [...versions.slice(0, version - 1), { ...cut, steps: cut.steps.slice(0, step) }];
    return replayConstruction(drawingId, prefix, trackedId)?.trial(id, point) ?? null;
  }
  return { trace: replay.trace, features: replay.features, trialAt };
}
