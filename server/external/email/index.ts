// Public interface of server/external/email; other areas import only this file.
export { EMAIL_ROUTES } from "./routes.ts";
export { EMAIL_SCHEMAS } from "./schemas.ts";
export {
  createEmailService,
  createEmailServiceFromEnv,
  EMAIL_API_KEY_VARIABLE,
  EMAIL_BODY_MAX,
  EMAIL_RECIPIENT_MAX,
  EMAIL_SENDER,
  EMAIL_SUBJECT_MAX,
  type EmailMessage,
  type EmailService,
} from "./service.ts";
export { EMAIL_ERRORS } from "./errors.ts";
export { ANNOUNCEMENT_EMAIL_MAX, sendAnnouncementEmail, type AddressBook } from "./announcement.ts";
export type { EmailTransport, EmailTransportResult, OutgoingEmail } from "./transport.ts";
