// DAN-851-1c2: the public interface of server/profile (docs/server-map.md).
import { describe, expect, it } from "vitest";
import * as area from "./index.ts";

describe("server/profile public interface", () => {
  it("exports the service factory, its errors and the pinned places (SRV-ME-PINS), presence and appearance backup", () => {
    expect(Object.keys(area).sort()).toEqual([
      "INTERFACE_LOCALE_INVALID_BODY",
      "INTERFACE_LOCALE_INVALID_JSON",
      "LABEL_VISIBLE",
      "PINS_MAX",
      "PIN_HREF_MAX",
      "PIN_HREF_SOURCE",
      "PIN_LABEL_MAX",
      "PRESENCE_STATUSES",
      "PROFILE_ERRORS",
      "accountAppearance",
      "createProfileService",
      "isAppearanceBody",
      "isPinHref",
      "isPinLabel",
      "isPresenceBody",
      "isPresenceStatus",
      "pinsRefusal",
      "readPins",
      "readPresence",
      "writePins",
      "writePresence",
    ]);
  });
});
