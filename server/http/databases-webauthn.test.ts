// DAN-840-3b (contract Ductus#1836 c.6940273164): the WebAuthn credential port
// the entry point builds reads/registers through the application withActor,
// and confirms a verified assertion through the separate auth connection.
// The factory is replaced here only to inspect this boundary, not the ceremony.
import { describe, expect, it, vi } from "vitest";

const made = vi.hoisted(() => ({
  calls: [] as unknown[],
  port: { list: vi.fn(), add: vi.fn(), use: vi.fn() },
}));

vi.mock(import("../database/index.ts"), async (original) => ({
  ...(await original()),
  createWebAuthnCredentials: (withActor: unknown) => {
    made.calls.push(withActor);
    return made.port as never;
  },
}));

const { withActor, confirmWebAuthnSession } = await import("../database/index.ts");
const { createDatabases } = await import("./databases.ts");

describe("createDatabases().main.webauthnCredentials", () => {
  it("keeps reading and registration on app while confirmation uses auth", () => {
    const port = createDatabases().main.webauthnCredentials;
    expect(port.list).toBe(made.port.list);
    expect(port.add).toBe(made.port.add);
    expect(port.use).toBe(confirmWebAuthnSession);
    expect(port.use).not.toBe(made.port.use);
    expect(made.calls).toEqual([withActor]);
  });
});
