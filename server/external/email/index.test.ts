import { describe, expect, it } from "vitest";
import * as area from "./index.ts";

describe("server/external/email public interface", () => {
  it("keeps routes and schemas empty (no HTTP route sends mail)", () => {
    expect(area.EMAIL_ROUTES).toEqual([]);
    expect(area.EMAIL_SCHEMAS).toEqual({});
  });

  it("exports the service and the closed error list", () => {
    expect(Object.keys(area).sort()).toEqual([
      "ANNOUNCEMENT_EMAIL_MAX",
      "EMAIL_API_KEY_VARIABLE",
      "EMAIL_BODY_MAX",
      "EMAIL_ERRORS",
      "EMAIL_RECIPIENT_MAX",
      "EMAIL_ROUTES",
      "EMAIL_SCHEMAS",
      "EMAIL_SENDER",
      "EMAIL_SUBJECT_MAX",
      "createEmailService",
      "createEmailServiceFromEnv",
      "sendAnnouncementEmail",
    ]);
  });
});
