import { describe, expect, it } from "vitest";
import { createFakeEmailTransport } from "../../../test-support/fake-email/index.ts";
import {
  ANNOUNCEMENT_EMAIL_MAX,
  createEmailService,
  type EmailService,
  sendAnnouncementEmail,
} from "./index.ts";

const MESSAGE = { subject: "Upisi u ljetni semestar", text: "Upisi počinju.\nVidimo se." };

describe("sendAnnouncementEmail", () => {
  it("sends one message to each address, from the fixed sender", async () => {
    const transport = createFakeEmailTransport();
    const sent = await sendAnnouncementEmail(
      createEmailService(transport),
      ["ana@fak-a.example.invalid", "dora@fak-a.example.invalid"],
      MESSAGE,
    );
    expect(sent).toBe(2);
    expect(transport.outbox()).toEqual([
      { from: "noreply@ductura.org", to: "ana@fak-a.example.invalid", ...MESSAGE },
      { from: "noreply@ductura.org", to: "dora@fak-a.example.invalid", ...MESSAGE },
    ]);
  });

  it("sends nothing while e-mail is off and stops at the first answer", async () => {
    let calls = 0;
    const off = createEmailService(null);
    const counting: EmailService = {
      send: (message) => {
        calls += 1;
        return off.send(message);
      },
    };
    expect(
      await sendAnnouncementEmail(
        counting,
        ["a@x.example.invalid", "b@x.example.invalid"],
        MESSAGE,
      ),
    ).toBe(0);
    expect(calls).toBe(1);
  });

  it("skips a refused address and keeps going; a throwing service counts as not sent", async () => {
    const transport = createFakeEmailTransport();
    const service = createEmailService(transport);
    let throwOnce = true;
    const flaky: EmailService = {
      send: (message) => {
        if (message.to === "b@x.example.invalid" && throwOnce) {
          throwOnce = false;
          return Promise.reject(new Error("transport down"));
        }
        return service.send(message);
      },
    };
    const sent = await sendAnnouncementEmail(
      flaky,
      ["ne-adresa", "b@x.example.invalid", "c@x.example.invalid"],
      MESSAGE,
    );
    expect(sent).toBe(1);
    expect(transport.outbox().map((m) => m.to)).toEqual(["c@x.example.invalid"]);
  });

  it("a subject the service refuses sends nothing (no header injection)", async () => {
    const transport = createFakeEmailTransport();
    const sent = await sendAnnouncementEmail(
      createEmailService(transport),
      ["a@x.example.invalid"],
      { subject: "Naslov\r\nBcc: drugi@x.example.invalid", text: "Tekst." },
    );
    expect(sent).toBe(0);
    expect(transport.outbox()).toEqual([]);
  });

  it("sends at most ANNOUNCEMENT_EMAIL_MAX messages", async () => {
    const transport = createFakeEmailTransport();
    const addresses = Array.from(
      { length: ANNOUNCEMENT_EMAIL_MAX + 3 },
      (_, i) => `osoba${i}@x.example.invalid`,
    );
    expect(await sendAnnouncementEmail(createEmailService(transport), addresses, MESSAGE)).toBe(
      ANNOUNCEMENT_EMAIL_MAX,
    );
    expect(transport.outbox()).toHaveLength(ANNOUNCEMENT_EMAIL_MAX);
  });
});
