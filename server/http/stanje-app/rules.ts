// SRV-STANJE-APP: the rule of the operator's reason and message. The same or
// stricter than the database (20261221880000_app_state.sql), so a body this
// passes is never refused there as a shape: lengths in code points, no C0 or
// C1 control character, no lone surrogate (PostgreSQL cannot store one) and
// no white space at either end.
import {
  APP_STATE_MESSAGE_MAX,
  APP_STATE_REASON_MAX,
  APP_STATE_REASON_MIN,
} from "../../contracts/index.ts";

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;
const LONE_SURROGATE = /\p{Cs}/u;

/** Is `text` a reason or message of `min` to `max` code points the database keeps as given? */
export function isCleanText(text: unknown, min: number, max: number): text is string {
  if (typeof text !== "string" || CONTROL.test(text) || LONE_SURROGATE.test(text)) return false;
  if (text !== text.trim()) return false;
  const length = [...text].length;
  return length >= min && length <= max;
}

export const isReason = (text: unknown): text is string =>
  isCleanText(text, APP_STATE_REASON_MIN, APP_STATE_REASON_MAX);

export const isMessage = (text: unknown): text is string =>
  isCleanText(text, 1, APP_STATE_MESSAGE_MAX);
