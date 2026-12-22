// ARH-C1: the optional requestKey of a write in the dev fake server. As on the server: one key per
// account and action, the same key with the same content writes nothing again (the route answers
// from what is stored now) and with other content it is 409. Call it after the access check and
// remember the key only once the write has succeeded: a refused write leaves the key free.
import type { State } from "./state.ts";

type Taken = { readonly fingerprint: string; readonly outcomeId: string | null };

// Kept by state.assignments, which a reset replaces, as the marks and grades are.
const TAKEN = new WeakMap<State["assignments"], Map<string, Taken>>();

/** The content of a request: every field of the body but the key itself, in a fixed order. */
export const contentOf = (body: object): readonly unknown[] =>
  Object.entries(body)
    .filter(([field]) => field !== "requestKey")
    .sort(([a], [b]) => (a < b ? -1 : 1));

export function requestKeyOf(
  state: State,
  accountId: string,
  action: string,
  requestKey: string | undefined,
  content: readonly unknown[],
): {
  readonly use: "new" | "repeat" | "other";
  /** What the first request wrote, when it was remembered with an id. */
  readonly outcomeId: string | null;
  readonly remember: (outcomeId?: string) => void;
} {
  if (requestKey === undefined) return { use: "new", outcomeId: null, remember: () => undefined };
  const all = TAKEN.get(state.assignments) ?? new Map<string, Taken>();
  const key = `${accountId}:${action}:${requestKey.toLowerCase()}`;
  const fingerprint = JSON.stringify(content);
  const kept = all.get(key);
  return {
    use: kept === undefined ? "new" : kept.fingerprint === fingerprint ? "repeat" : "other",
    outcomeId: kept?.outcomeId ?? null,
    remember: (outcomeId) => {
      all.set(key, { fingerprint, outcomeId: outcomeId ?? null });
      TAKEN.set(state.assignments, all);
    },
  };
}
