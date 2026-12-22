// ARH-C1: the optional requestKey of a write in the dev fake server. As on the server: one key per
// account and action, the same key with the same content writes nothing again (the route answers
// from what is stored now) and with other content it is 409. Call it after the access check and
// remember the key only once the write has succeeded: a refused write leaves the key free.
import type { State } from "./state.ts";

// Kept by state.assignments, which a reset replaces, as the marks and grades are.
const TAKEN = new WeakMap<State["assignments"], Map<string, string>>();

export function requestKeyOf(
  state: State,
  accountId: string,
  action: string,
  requestKey: string | undefined,
  content: readonly unknown[],
): { readonly use: "new" | "repeat" | "other"; readonly remember: () => void } {
  if (requestKey === undefined) return { use: "new", remember: () => undefined };
  const all = TAKEN.get(state.assignments) ?? new Map<string, string>();
  const key = `${accountId}:${action}:${requestKey.toLowerCase()}`;
  const fingerprint = JSON.stringify(content);
  const kept = all.get(key);
  return {
    use: kept === undefined ? "new" : kept === fingerprint ? "repeat" : "other",
    remember: () => {
      all.set(key, fingerprint);
      TAKEN.set(state.assignments, all);
    },
  };
}
