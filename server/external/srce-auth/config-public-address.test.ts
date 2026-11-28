// F4S-16: the login configuration of a development or test build refuses a
// redirect on a public https host, as the entry point does at start.
import { describe, expect, it } from "vitest";

import { AuthConfigError, loadAuthConfig } from "./index.ts";

const FAKE = {
  DUCTUS_AUTH_PROVIDER: "fake-oidc",
  OIDC_ISSUER: "http://127.0.0.1:9400",
  OIDC_CLIENT_ID: "ductus-test",
  OIDC_CLIENT_SECRET: "test-only-client-secret",
};

describe("loadAuthConfig outside a production build (F4S-16)", () => {
  it.each(["development", "test"])("refuses NODE_ENV %s with a public https redirect", (env) => {
    const load = () =>
      loadAuthConfig({
        ...FAKE,
        NODE_ENV: env,
        OIDC_REDIRECT_URI: "https://ductura.org/api/v1/auth/callback",
      });
    expect(load).toThrow(AuthConfigError);
    expect(load).toThrow(/public https host needs a production build/u);
  });

  it.each([
    "http://localhost:3000/api/v1/auth/callback",
    "https://localhost:3000/api/v1/auth/callback",
    "https://ductura.example.invalid/api/v1/auth/callback",
  ])("keeps a local redirect %s", (redirect) => {
    const config = loadAuthConfig({ ...FAKE, NODE_ENV: "test", OIDC_REDIRECT_URI: redirect });
    expect(config.redirectUri.href).toBe(redirect);
  });
});
