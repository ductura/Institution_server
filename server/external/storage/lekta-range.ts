import type { Node as PmNode, ResolvedPos } from "@tiptap/pm/model";

type ParsedRangeStep = { stepType: string; from?: number; to?: number; structure?: true };

/** Checks the range of the single replacement after the format-specific reader. */
export function hasLektaReplacementRange(
  document: PmNode,
  steps: readonly ParsedRangeStep[],
): boolean {
  const step = steps[0];
  return (
    steps.length === 1 &&
    step?.stepType === "replace" &&
    step.structure !== true &&
    isLektaRangeWithinTextblock(document, step.from, step.to)
  );
}

/** Checks a Lekta replacement against the document immediately before the event. */
export function isLektaRangeWithinTextblock(document: PmNode, from: unknown, to: unknown): boolean {
  if (
    typeof from !== "number" ||
    typeof to !== "number" ||
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 1 ||
    to < from ||
    to > document.content.size
  ) {
    return false;
  }

  const start = document.resolve(from);
  const end = document.resolve(to);
  return (
    start.parent.isTextblock &&
    end.parent.isTextblock &&
    start.sameParent(end) &&
    !splitsSurrogatePair(start) &&
    !splitsSurrogatePair(end)
  );
}

function splitsSurrogatePair(position: ResolvedPos): boolean {
  // Read only the text directly before and after the position. Inline atoms occupy
  // positions themselves, so the block's concatenated text would give wrong offsets.
  const before = position.nodeBefore?.text ?? "";
  const after = position.nodeAfter?.text ?? "";
  const left = before.charCodeAt(before.length - 1);
  const right = after.charCodeAt(0);
  return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff;
}
