// Stable codes of the mail port (docs/CODE_STYLE.md §8). The Croatian text is
// in locales/hr.json under `email`; no code carries an address or a provider text.
// The area may not import `domain`; these are the shapes of `AppError` and `Result` (§8).
export type EmailError = { code: string; messageKey: string };
export type EmailResult<T> = { ok: true; value: T } | { ok: false; error: EmailError };

const error = (code: string, messageKey: string): EmailError => ({ code, messageKey });

/** No API key in the environment: sending is off and nothing leaves the server. */
export const EMAIL_DISABLED = error("EMAIL_DISABLED", "email.disabled");
export const EMAIL_RECIPIENT_INVALID = error("EMAIL_RECIPIENT_INVALID", "email.recipient_invalid");
export const EMAIL_SUBJECT_INVALID = error("EMAIL_SUBJECT_INVALID", "email.subject_invalid");
export const EMAIL_BODY_INVALID = error("EMAIL_BODY_INVALID", "email.body_invalid");
export const EMAIL_REJECTED = error("EMAIL_REJECTED", "email.rejected");
export const EMAIL_UNAVAILABLE = error("EMAIL_UNAVAILABLE", "email.unavailable");

export const EMAIL_ERRORS = [
  EMAIL_DISABLED,
  EMAIL_RECIPIENT_INVALID,
  EMAIL_SUBJECT_INVALID,
  EMAIL_BODY_INVALID,
  EMAIL_REJECTED,
  EMAIL_UNAVAILABLE,
] as const;
