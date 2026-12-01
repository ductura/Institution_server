export {
  compareStructuredSnapshots,
  compareStructuredWorkVersions,
  compareWorkVersions,
  type CompareDeps,
  type CompareResult,
  type CompareUnavailableReason,
  MAX_COMPARE_READ_BYTES,
  MAX_COMPARE_SEGMENTS,
} from "./compare.ts";
export {
  blocksOf,
  type CompareBlock,
  type CompareChange,
  type CompareEntry,
  type CompareMove,
  type BlockPlace,
  blockIdsOf,
  moveSummary,
  diffBlocks,
  MAX_COMPARE_BLOCKS,
  MAX_COMPARE_DIFF_CELLS,
} from "./blocks.ts";
