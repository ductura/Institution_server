// Public interface of server/domain/writing-pace; other folders import only this file.
export { daysBetween, isCalendarDay, nextDay } from "./days.ts";
export {
  MAX_HISTORY_DAYS,
  wordsHistory,
  type WordsDay,
  type WordsHistory,
  type WordsPoint,
} from "./history.ts";
export { MAX_SCOPE_WORDS, dailyWordTarget, type Pace, type PaceInput } from "./pace.ts";
