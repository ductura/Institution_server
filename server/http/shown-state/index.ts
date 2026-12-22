export type ShownState = { readonly submitted: boolean; readonly hash: string };

/** Read only one unambiguous display proof. Callers decide whether it is optional. */
export function shownState(fields: readonly string[] | undefined): ShownState | undefined {
  if (fields?.length !== 1) return undefined;
  const match = /^(live|submitted):([0-9a-f]{64})$/.exec(fields[0]!);
  return match ? { submitted: match[1] === "submitted", hash: match[2]! } : undefined;
}
