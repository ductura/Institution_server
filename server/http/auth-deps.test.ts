import { beforeEach, describe, expect, it, vi } from "vitest";

// SIG-ODJAVA-SRV: loadAuthDeps hands a failed close to one retry queue over the
// very close it uses itself. The database and the queue are replaced here, so
// only the wiring is checked; the queue has its own tests.
const schedule = vi.fn<(token: string) => Promise<void>>(() => Promise.resolve());
const createCloseRetry = vi.fn((_options: { close: (token: string) => Promise<boolean> }) => ({
  schedule,
}));

vi.mock("./session-close-retry.ts", () => ({ createCloseRetry }));
// SRV-SESIJE-UREDAJ-PRIJAVA: the statements the note runs, through the mocked withActor.
const statements: { token: string; sql: string; args: readonly unknown[] | undefined }[] = [];
vi.mock("../database/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../database/index.ts")>()),
  openSession: vi.fn(),
  withActor: vi.fn(
    async (
      token: string,
      run: (tx: { query: (sql: string, args?: readonly unknown[]) => unknown }) => unknown,
    ) =>
      run({
        query: async (sql: string, args?: readonly unknown[]) => {
          statements.push({ token, sql, args });
          return { rows: [{ noted: true }], rowCount: 1 };
        },
      }),
  ),
}));

const { loadAuthDeps } = await import("./auth.ts");

const ENV = {
  DUCTUS_AUTH_PROVIDER: "fake-oidc",
  OIDC_ISSUER: "http://127.0.0.1:9400",
  OIDC_CLIENT_ID: "ductus-test",
  OIDC_CLIENT_SECRET: "test-only-client-secret",
  OIDC_REDIRECT_URI: "http://localhost:3000/api/auth/callback",
  NODE_ENV: "test",
};

describe("loadAuthDeps: retry of a failed close", () => {
  beforeEach(() => {
    schedule.mockClear();
    createCloseRetry.mockClear();
  });

  it("builds one queue over its own closeSession and hands it the token", () => {
    const deps = loadAuthDeps(ENV);
    expect(createCloseRetry).toHaveBeenCalledOnce();
    expect(createCloseRetry.mock.calls[0]?.[0].close).toBe(deps.closeSession);
    expect(schedule).not.toHaveBeenCalled();
    deps.retryClose?.("session-token-a");
    deps.retryClose?.("session-token-b");
    expect(createCloseRetry).toHaveBeenCalledOnce();
    expect(schedule.mock.calls).toEqual([["session-token-a"], ["session-token-b"]]);
  });
});

describe("loadAuthDeps: the device of a new session (SRV-SESIJE-UREDAJ-PRIJAVA)", () => {
  it("gives the login a note that runs app.note_my_session_device as the new session", async () => {
    statements.length = 0;
    const deps = loadAuthDeps(ENV);
    expect(deps.noteDevice).toBeTypeOf("function");
    await expect(
      deps.noteDevice?.("session-token-c", { browser: "safari", platform: "ios" }),
    ).resolves.toBe(true);
    expect(statements).toEqual([
      {
        token: "session-token-c",
        sql: "SELECT app.note_my_session_device($1::text, $2::text) AS noted",
        args: ["safari", "ios"],
      },
    ]);
  });
});
