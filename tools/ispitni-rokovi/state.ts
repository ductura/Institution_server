import { readFileSync } from "node:fs";

import type { Proposal, RunState } from "./types.ts";

/**
 * The previous run's state. A missing file is a first run; a file that exists but
 * cannot be read as state stops the run (fail closed), because treating it as a first
 * run would silently drop the baseline that changes are compared against.
 */
export function parseState(raw: string): RunState {
  const value: unknown = JSON.parse(raw);
  const state = value as Partial<RunState> | null;
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  if (
    !isRecord(state) ||
    !isRecord(state.hashes) ||
    !isRecord(state.proposals) ||
    Object.values(state.hashes).some((h) => typeof h !== "string" || !/^[0-9a-f]{64}$/.test(h)) ||
    Object.values(state.proposals).some(
      (p) =>
        !isRecord(p) ||
        (p as Partial<Proposal>).schema !== "ductura-local-calendar-proposal/1" ||
        !Array.isArray((p as Partial<Proposal>).terms),
    )
  ) {
    throw new Error("state: not a collector state file");
  }
  return state as RunState;
}

export function readState(path: string): RunState | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return parseState(raw);
}
