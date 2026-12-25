import type { EvidenceSegment } from "../../domain/index.ts";
import { restoreShaped } from "../../evidence/index.ts";

import { sessionOf, type SessionSpan } from "./session-words.ts";

export type SessionRestore = { from: string; to: string; restored: boolean };

/**
 * Whether an earlier version was restored in each session (VR-2b), in the order
 * of `sessions`. A mark belongs to the session its segment's words are counted
 * in, never to a minute. As in the replay, a mark on a segment that does not end
 * with a restore's change is no restore (`restoreShaped`): text typed back to an
 * earlier version is typed. `hashes[i]` is the hash of `segments[i]`.
 */
export function sessionRestores(
  segments: readonly EvidenceSegment[],
  hashes: readonly string[],
  marks: ReadonlySet<string>,
  sessions: readonly SessionSpan[],
): SessionRestore[] {
  const restored = new Set<number>();
  for (const [index, segment] of segments.entries()) {
    if (marks.has(hashes[index]!) && restoreShaped(segment)) {
      restored.add(sessionOf(sessions, segment));
    }
  }
  return sessions.map(({ from, to }, index) => ({ from, to, restored: restored.has(index) }));
}
