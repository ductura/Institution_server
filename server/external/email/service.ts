// Service of server/external/email: validates a message, fixes the sender to
// noreply@ductura.org and hands it to the transport. Sending is off unless the
// environment carries an API key (`EMAIL_API_KEY`); then nothing is sent.
import {
  type EmailResult,
  EMAIL_BODY_INVALID,
  EMAIL_DISABLED,
  EMAIL_RECIPIENT_INVALID,
  EMAIL_REJECTED,
  EMAIL_SUBJECT_INVALID,
  EMAIL_UNAVAILABLE,
} from "./errors.ts";
import type { EmailTransport } from "./transport.ts";

export const EMAIL_SENDER = "noreply@ductura.org";
export const EMAIL_API_KEY_VARIABLE = "EMAIL_API_KEY";
export const EMAIL_RECIPIENT_MAX = 254;
export const EMAIL_SUBJECT_MAX = 200;
export const EMAIL_BODY_MAX = 100_000;

export type EmailMessage = { to: string; subject: string; text: string };

export type EmailService = {
  send(message: EmailMessage): Promise<EmailResult<{ sent: true }>>;
};

// One address, no display name, no list, no quoting: what a notice needs and
// nothing a header could be smuggled in through.
const ADDRESS =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const LINE_BREAK = /[\r\n\u2028\u2029]/;

function validate(message: EmailMessage): EmailResult<EmailMessage> {
  const { to, subject, text } = message;
  if (typeof to !== "string" || to.length > EMAIL_RECIPIENT_MAX || !ADDRESS.test(to)) {
    return { ok: false, error: EMAIL_RECIPIENT_INVALID };
  }
  if (
    typeof subject !== "string" ||
    subject.trim() === "" ||
    subject.length > EMAIL_SUBJECT_MAX ||
    LINE_BREAK.test(subject) ||
    CONTROL.test(subject)
  ) {
    return { ok: false, error: EMAIL_SUBJECT_INVALID };
  }
  if (typeof text !== "string" || text.trim() === "" || text.length > EMAIL_BODY_MAX) {
    return { ok: false, error: EMAIL_BODY_INVALID };
  }
  return { ok: true, value: { to, subject, text } };
}

/** `transport` null means sending is off: every `send` returns EMAIL_DISABLED. */
export function createEmailService(transport: EmailTransport | null): EmailService {
  return {
    async send(message) {
      if (transport === null) return { ok: false, error: EMAIL_DISABLED };
      const checked = validate(message);
      if (!checked.ok) return checked;
      try {
        const result = await transport.send({ from: EMAIL_SENDER, ...checked.value });
        if (result.ok) return { ok: true, value: { sent: true } };
        return {
          ok: false,
          error: result.fault === "rejected" ? EMAIL_REJECTED : EMAIL_UNAVAILABLE,
        };
      } catch {
        return { ok: false, error: EMAIL_UNAVAILABLE };
      }
    },
  };
}

/**
 * Sending is on only when the environment has a non-empty API key AND a
 * provider factory is given. There is no switch besides the key. The factory
 * gets the key; the key is never logged, returned or put in an error.
 */
export function createEmailServiceFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  createProviderTransport?: (apiKey: string) => EmailTransport,
): EmailService {
  const apiKey = env[EMAIL_API_KEY_VARIABLE]?.trim() ?? "";
  if (apiKey === "" || createProviderTransport === undefined) return createEmailService(null);
  return createEmailService(createProviderTransport(apiKey));
}
