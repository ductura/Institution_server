// Port of the transactional mail transport (POG-EMAIL-TRANSAKCIJSKI). The real
// provider is not part of this code: the owner switches it on later, with his
// own account and key. Tests use the fake in test-support/fake-email.
export type OutgoingEmail = { from: string; to: string; subject: string; text: string };

/** A transport reports only a closed fault class, never provider text (it may carry the address). */
export type EmailTransportResult = { ok: true } | { ok: false; fault: "rejected" | "unavailable" };

export type EmailTransport = {
  send(message: OutgoingEmail): Promise<EmailTransportResult>;
};
