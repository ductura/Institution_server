// LTI13-SRV: the origin layer lets exactly an LTI 1.3 platform's two posts through
// without a same-site Origin (the platform's page and its authorization endpoint post
// cross-site by design) and keeps checking everything else, the signed-in LTI routes
// included (they read the session cookie). The module of the two posts never reads the
// session cookie and never opens a session (D-09).
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";

import { describe, expect, it } from "vitest";

import { ltiLaunchPost, ltiInitiationPost, ROUTES } from "../contracts/index.ts";

import { LTI_PLATFORM_ROUTES, originLayer } from "./mutation-request.ts";

const ORIGIN = "https://ductura.example.invalid";

async function fromPlatform(method: string, url: string): Promise<"next" | number> {
  let status = 0;
  const set = new Map<string, string>();
  const response = {
    headersSent: false,
    hasHeader: (key: string) => set.has(key.toLowerCase()),
    setHeader: (key: string, value: string) => set.set(key.toLowerCase(), value),
    getHeaderNames: () => [...set.keys()],
    removeHeader: (key: string) => set.delete(key.toLowerCase()),
    addTrailers: () => undefined,
    writeHead(code: number) {
      status = code;
    },
    end: () => undefined,
  } as unknown as ServerResponse;
  const headers = { origin: "https://lms.example.invalid", "sec-fetch-site": "cross-site" };
  const request = {
    method,
    url,
    headers,
    headersDistinct: { origin: [headers.origin], "sec-fetch-site": [headers["sec-fetch-site"]] },
  } as unknown as IncomingMessage;
  const outcome = await originLayer(ORIGIN)(request, response);
  return outcome === "next" ? "next" : status;
}

describe("origin layer and an LTI 1.3 platform", () => {
  it("names exactly the platform's two posts, both public contracts at exact paths", () => {
    expect(LTI_PLATFORM_ROUTES).toEqual(
      new Set([ltiInitiationPost, ltiLaunchPost].map((r) => `${r.method} ${r.path}`)),
    );
    for (const entry of LTI_PLATFORM_ROUTES) {
      expect(entry).not.toMatch(/[{}]/u);
      const route = ROUTES.find((r) => `${r.method} ${r.path}` === entry);
      expect(route?.access).toBe("anyone");
      expect(route?.errors.some((e) => e.status === 401)).toBe(false);
    }
  });

  it("lets the cross-site login and launch posts through", async () => {
    expect(await fromPlatform("POST", "/api/v1/lti/initiation")).toBe("next");
    expect(await fromPlatform("POST", "/api/v1/lti/launch")).toBe("next");
  });

  it.each([
    ["POST", "/api/v1/lti/launch/claim"],
    ["POST", "/api/v1/lti/launches/4c3b2a19-0f8e-4d7c-9b6a-5f4e3d2c1b01/resource-link"],
    ["POST", "/api/v1/lti/launches/4c3b2a19-0f8e-4d7c-9b6a-5f4e3d2c1b01/deep-link"],
    ["POST", "/api/v1/lti/assignments/4c3b2a19-0f8e-4d7c-9b6a-5f4e3d2c1ba1/scores"],
    ["PUT", "/api/v1/lti/launch"],
    ["POST", "/api/v1/lti/launch/"],
    ["POST", "/api/v1/LTI/login"],
  ])("refuses a cross-site %s %s, as any other route", async (method, url) => {
    expect(await fromPlatform(method, url)).toBe(403);
  });

  it("keeps the two posts away from the session: no session cookie read, none opened", () => {
    const code = readFileSync(new URL("./lti13/index.ts", import.meta.url), "utf8");
    const posts = code.slice(code.indexOf("async function login("), code.indexOf("  return ["));
    expect(posts).not.toMatch(/liveSessionTokenFromCookie|ductus_session|openSession|withActor\(/u);
  });
});
