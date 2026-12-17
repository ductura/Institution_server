import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createFakeEmailTransport } from "../../../test-support/fake-email/index.ts";
import {
  createEmailService,
  createEmailServiceFromEnv,
  EMAIL_API_KEY_VARIABLE,
  EMAIL_ERRORS,
  EMAIL_SENDER,
  type EmailTransport,
} from "./index.ts";

const MESSAGE = { to: "student@example.invalid", subject: "Obavijest", text: "Tekst obavijesti." };

describe("email service", () => {
  it("sends from noreply@ductura.org through the transport", async () => {
    const transport = createFakeEmailTransport();
    const result = await createEmailService(transport).send(MESSAGE);
    expect(result).toEqual({ ok: true, value: { sent: true } });
    expect(transport.outbox()).toEqual([{ from: "noreply@ductura.org", ...MESSAGE }]);
    expect(EMAIL_SENDER).toBe("noreply@ductura.org");
  });

  it("is off without a transport: nothing is sent", async () => {
    const result = await createEmailService(null).send(MESSAGE);
    expect(result).toEqual({
      ok: false,
      error: { code: "EMAIL_DISABLED", messageKey: "email.disabled" },
    });
  });

  it("is off when the environment has no key, an empty key or no provider factory", async () => {
    const transport = createFakeEmailTransport();
    const factory = () => transport;
    for (const service of [
      createEmailServiceFromEnv({}, factory),
      createEmailServiceFromEnv({ [EMAIL_API_KEY_VARIABLE]: "" }, factory),
      createEmailServiceFromEnv({ [EMAIL_API_KEY_VARIABLE]: "   " }, factory),
      createEmailServiceFromEnv({ [EMAIL_API_KEY_VARIABLE]: "fake-key" }),
    ]) {
      const result = await service.send(MESSAGE);
      expect(result.ok).toBe(false);
    }
    expect(transport.outbox()).toEqual([]);
  });

  it("turns on only with a key, and hands the key to the factory only", async () => {
    const transport = createFakeEmailTransport();
    let seen = "";
    const service = createEmailServiceFromEnv({ [EMAIL_API_KEY_VARIABLE]: " fake-key " }, (key) => {
      seen = key;
      return transport;
    });
    expect((await service.send(MESSAGE)).ok).toBe(true);
    expect(seen).toBe("fake-key");
    expect(JSON.stringify(transport.outbox())).not.toContain("fake-key");
  });

  it.each([
    ["", "EMAIL_RECIPIENT_INVALID"],
    ["no-at-sign", "EMAIL_RECIPIENT_INVALID"],
    ["a@b", "EMAIL_RECIPIENT_INVALID"],
    ["a@example.invalid\r\nBcc: x@example.invalid", "EMAIL_RECIPIENT_INVALID"],
    ["Ime <a@example.invalid>", "EMAIL_RECIPIENT_INVALID"],
    ["a@example.invalid, b@example.invalid", "EMAIL_RECIPIENT_INVALID"],
    [`${"a".repeat(250)}@example.invalid`, "EMAIL_RECIPIENT_INVALID"],
  ])("rejects recipient %j before the transport", async (to, code) => {
    const transport = createFakeEmailTransport();
    const result = await createEmailService(transport).send({ ...MESSAGE, to });
    expect(result).toMatchObject({ ok: false, error: { code } });
    expect(transport.outbox()).toEqual([]);
  });

  it.each(["", "  ", "Naslov\r\nBcc: x@example.invalid", "Naslov\nx", "a\u0000b", "x".repeat(201)])(
    "rejects subject %j",
    async (subject) => {
      const transport = createFakeEmailTransport();
      const result = await createEmailService(transport).send({ ...MESSAGE, subject });
      expect(result).toMatchObject({ ok: false, error: { code: "EMAIL_SUBJECT_INVALID" } });
      expect(transport.outbox()).toEqual([]);
    },
  );

  it.each(["", "   ", "x".repeat(100_001)])("rejects body of bad size", async (text) => {
    const transport = createFakeEmailTransport();
    const result = await createEmailService(transport).send({ ...MESSAGE, text });
    expect(result).toMatchObject({ ok: false, error: { code: "EMAIL_BODY_INVALID" } });
  });

  it("maps transport faults and throws to closed codes without provider text", async () => {
    const transport = createFakeEmailTransport();
    const service = createEmailService(transport);
    transport.failWith("rejected");
    expect(await service.send(MESSAGE)).toMatchObject({ error: { code: "EMAIL_REJECTED" } });
    transport.failWith("unavailable");
    expect(await service.send(MESSAGE)).toMatchObject({ error: { code: "EMAIL_UNAVAILABLE" } });
    const throwing: EmailTransport = { send: () => Promise.reject(new Error(MESSAGE.to)) };
    const result = await createEmailService(throwing).send(MESSAGE);
    expect(result).toEqual({
      ok: false,
      error: { code: "EMAIL_UNAVAILABLE", messageKey: "email.unavailable" },
    });
    expect(JSON.stringify(result)).not.toContain("example.invalid");
  });

  it("has a Croatian text for every message key", () => {
    const catalog = JSON.parse(readFileSync("locales/hr.json", "utf8")) as {
      email?: Record<string, string>;
    };
    for (const error of EMAIL_ERRORS) {
      const key = error.messageKey.replace(/^email\./, "");
      expect(catalog.email?.[key], error.messageKey).toBeTruthy();
    }
  });
});
