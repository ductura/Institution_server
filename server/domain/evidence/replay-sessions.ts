/** D-239: one opening is one consecutive run of the same client session
 * in chain order. Never join a reopened session to an earlier run by id. */
export function replaySessionRanges(segments: readonly { sessionId: string }[]) {
  const ranges: { firstIndex: number; lastIndex: number }[] = [];
  let previous: string | undefined;
  for (const [index, segment] of segments.entries()) {
    const current = ranges.at(-1);
    if (!current || previous !== segment.sessionId) {
      ranges.push({ firstIndex: index, lastIndex: index });
    } else {
      current.lastIndex = index;
    }
    previous = segment.sessionId;
  }
  return ranges;
}
