import { isRevisionText, REVISION_TEXT_MAX } from "../domain/collaboration/index.ts";

/**
 * ED-OGL-6-SRV (Ductus#2074 c.7825274188): the student's message to the
 * mentor with a submission. The value as sent is normalized here, once: NFC,
 * then trimmed; no value, null and an empty string after the trim are no
 * message (null). What is left must be a revision text (isRevisionText, the
 * same rule as collaboration.is_revision_text and evidence.is_submission_message):
 * 1 to REVISION_TEXT_MAX code points, a visible character, no control
 * character but newline and tab, no bidi control. Anything else is invalid
 * (422). The text is never logged and never part of an error.
 */
export const SUBMISSION_MESSAGE_MAX = REVISION_TEXT_MAX;

export type SubmissionMessage = { ok: true; message: string | null } | { ok: false };

export function normalizeSubmissionMessage(value: unknown): SubmissionMessage {
  if (value === undefined || value === null) return { ok: true, message: null };
  if (typeof value !== "string") return { ok: false };
  const message = value.normalize("NFC").trim();
  if (message === "") return { ok: true, message: null };
  return isRevisionText(message) ? { ok: true, message } : { ok: false };
}
