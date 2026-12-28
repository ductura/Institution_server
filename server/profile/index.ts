// Public interface of server/profile; other areas import only this file.
export {
  createProfileService,
  INTERFACE_LOCALE_INVALID_BODY,
  INTERFACE_LOCALE_INVALID_JSON,
  PROFILE_ERRORS,
  type ProfileService,
} from "./service.ts";
// SRV-ME-PINS: the signed-in person's pinned places.
export {
  isPinHref,
  isPinLabel,
  LABEL_VISIBLE,
  PIN_HREF_MAX,
  PIN_HREF_SOURCE,
  PIN_LABEL_MAX,
  PINS_MAX,
  pinsRefusal,
  readPins,
  writePins,
  type Pin,
  type PinsOutcome,
  type PinsRefusal,
} from "./pins.ts";
// SRV-STANJE: the presence of the signed-in person.
export {
  isPresenceBody,
  isPresenceStatus,
  PRESENCE_STATUSES,
  readPresence,
  writePresence,
  type PresenceOutcome,
  type PresenceStatus,
} from "./presence.ts";
export { accountAppearance, isAppearanceBody, type AppearanceOutcome } from "./appearance.ts";
