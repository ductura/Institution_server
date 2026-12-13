// NF-A-OBAVIJEST-SRV: one announcement by e-mail to every address of its audience, after the
// announcement is committed. The audience comes from membership in the database; an address comes
// only from an address book the server is given. No address of an account is stored (D-73), so
// server/server.ts gives none and nothing is sent. Every message is checked and sent by the
// service (one address, fixed sender); a refusal of one address never stops the others and never
// throws. Sending off (EMAIL_DISABLED) stops at the first answer: nothing leaves the server.
import { EMAIL_DISABLED } from "./errors.ts";
import type { EmailService } from "./service.ts";

/** The addresses of the given accounts that the server may write to; any it does not have are left out. */
export type AddressBook = (userIds: readonly string[]) => Promise<readonly string[]>;

/** At most this many messages for one announcement; the rest are not sent. */
export const ANNOUNCEMENT_EMAIL_MAX = 5000;

/**
 * Sends subject and text to each address, one message each, in order. Answers how many the
 * service accepted. Never throws.
 */
export async function sendAnnouncementEmail(
  service: EmailService,
  addresses: readonly string[],
  message: { readonly subject: string; readonly text: string },
): Promise<number> {
  let sent = 0;
  for (const to of addresses.slice(0, ANNOUNCEMENT_EMAIL_MAX)) {
    let result: Awaited<ReturnType<EmailService["send"]>>;
    try {
      result = await service.send({ to, subject: message.subject, text: message.text });
    } catch {
      continue;
    }
    if (result.ok) sent += 1;
    else if (result.error.code === EMAIL_DISABLED.code) return sent;
  }
  return sent;
}
