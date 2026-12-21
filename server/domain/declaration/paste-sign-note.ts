import { isNodeId } from "../document/index.ts";

// ZNAK-BILJESKA-IZVOZ-SRV (Daniel 18. 12. 2026.): the student's note beside the
// sign of a part added at once (`Dio dodan odjednom`). It is an event
// explanation like any other (evidence.event_explanation, only ever added, in
// the evidence export); what makes it the note of a sign is its event id,
// `paste-sign/<block id>`, which names the place in the work. The client takes
// a sign as answered when its place has such a note, so a note that says
// nothing is refused before it is written: an empty note never clears a sign.

/** The event ids of the notes beside a sign start with this; the rest is the block id. */
export const PASTE_SIGN_EVENT_PREFIX = "paste-sign/";

/** Whether the event id claims to name a sign, well formed or not. */
export function isPasteSignEventId(eventId: string): boolean {
  return eventId.startsWith(PASTE_SIGN_EVENT_PREFIX);
}

/** The block the sign stands beside, or null when the id names no block. */
export function pasteSignBlockOf(eventId: string): string | null {
  if (!isPasteSignEventId(eventId)) return null;
  const blockId = eventId.slice(PASTE_SIGN_EVENT_PREFIX.length);
  // An event id is lower case, as every node id the editor mints.
  return isNodeId(blockId) && blockId === blockId.toLowerCase() ? blockId : null;
}

// Zero-width characters, fillers (U+3164 is a letter) and variation selectors draw nothing.
const DRAWS_NOTHING = /\p{Default_Ignorable_Code_Point}/gu;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** Whether the text of a note says anything: at least one visible letter or digit. */
export function saysSomething(text: string | null): text is string {
  return text !== null && LETTER_OR_DIGIT.test(text.replace(DRAWS_NOTHING, ""));
}
