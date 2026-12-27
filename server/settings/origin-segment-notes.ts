// ED-POB-37: whether a range of origin may belong to a note (footnote) of a
// block, from the environment. ORIGIN_SEGMENT_NOTES "on" turns it on; unset or
// "off" keeps it off: a range with `note` is 422 and every answer is as before.
// Anything else is a startup problem, never a silent default. It is turned on by
// the operator at a release, only once the published web reads the new fields
// (docs/contracts/origin-segments-v1.md); the repository turns it on for no
// environment. Only an own data property counts: an inherited key is as if
// unset, and a getter is refused without being called. The problem names the
// variable, never its value.
type Env = Readonly<Record<string, string | undefined>>;

const NOTES = "ORIGIN_SEGMENT_NOTES";

/** The own value: undefined when unset, null when it is not a plain string. */
function ownValue(env: Env): string | null | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(env, NOTES);
  if (descriptor === undefined) return undefined;
  const value: unknown = descriptor.value;
  return typeof value === "string" ? value : null;
}

/** The problem of the variable, by name only; empty when it is unset, "on" or "off". */
export function originSegmentNotesProblems(env: Env): string[] {
  const value = ownValue(env);
  return value === undefined || value === "on" || value === "off"
    ? []
    : [`${NOTES} is neither on nor off`];
}

/** Whether ranges of notes are recorded and answered; off unless exactly "on". */
export function originSegmentNotes(env: Env): boolean {
  return ownValue(env) === "on";
}
