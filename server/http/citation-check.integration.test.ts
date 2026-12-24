import { afterEach, describe, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../database/index.ts";
import { CROSSREF_GATE, OPENALEX_GATE } from "./crossref-gate.ts";
import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { startServer, type Running } from "./start.ts";

import { createCitationCheckRoutesFor } from "./citation-check.ts";

const ORIGIN = "https://ductura.example.invalid";
const COOKIE = `__Host-ductus_session=${"T".repeat(43)}`;
const QUERY = "doi=10.99999%2Fizmisljeni";
const DEVELOPMENT = {
  NODE_ENV: "development",
  DUCTUS_AUTH_PROVIDER: "fake-oidc",
  ["SOURCE_LOOKUP_CONTACT"]: "operater@example.invalid",
};
let running: Running | undefined;

afterEach(async () => {
  CROSSREF_GATE.at = 0;
  OPENALEX_GATE.at = 0;
  await running?.close();
});

async function open(
  row: { slug?: string; role?: string; expired?: boolean } = {},
  env: NodeJS.ProcessEnv = DEVELOPMENT,
) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) =>
    String(input).startsWith("https://api.openalex.org/")
      ? Response.json({ ["display_name"]: "Izmišljeni rad", ["is_retracted"]: false })
      : Response.json({
          message: {
            ["DOI"]: "10.99999/izmisljeni",
            title: ["Izmišljeni rad"],
            author: [{ family: "Izmišljenić", given: "Roko" }],
            issued: { "date-parts": [[2025]] },
          },
        }),
  );
  const withActor: WithActor = async (_token, transact) => {
    if (row.expired) throw Object.assign(new Error("expired fixture"), { code: "ZD401" });
    const actor = {
      ["institution_slug"]: row.slug ?? "demo-fakultet",
      institutionDisplayName: null,
      homeOrg: null,
      displayName: null,
      roles: [row.role ?? "student"],
      userId: "00000000-0000-0000-0000-000000000001",
      institutionId: "00000000-0000-0000-0000-000000000002",
    };
    return transact({ query: async () => ({ rows: [actor] }) } as unknown as ActorTransaction);
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createCitationCheckRoutesFor({ withActor }, env, fetcher),
  });
  const send = (
    path: "verify-existence" | "enrich" = "verify-existence",
    query = QUERY,
    headers: Record<string, string> = {},
  ) =>
    fetch(`http://127.0.0.1:${running?.port}/api/v1/citations/${path}?${query}`, {
      headers: { cookie: COOKIE, ...headers },
    });
  return { send, fetcher };
}

describe("GET /api/v1/citations/*", () => {
  it("verifies a DOI and limits a quick repeat of another reference with Retry-After", async () => {
    const { send, fetcher } = await open();
    const found = await send();
    expect(found.status).toBe(200);
    expect(found.headers.get("cache-control")).toBe("no-store");
    await expect(found.json()).resolves.toEqual({ verdict: "found", doiResolved: true });
    const limited = await send("verify-existence", "doi=10.99999%2Fdrugi");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("1");
    expect(fetcher).toHaveBeenCalledTimes(2); // Crossref, then OpenAlex
  });

  it("answers the same reference from the cache without a second call", async () => {
    const { send, fetcher } = await open();
    await send();
    expect((await send()).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(2); // Crossref, then OpenAlex
  });

  it("enriches a DOI with the candidate, its fields and provenance", async () => {
    const { send } = await open();
    const response = await send("enrich");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      candidate: {
        provider: "crossref",
        score: 1,
        fields: {
          authors: "Izmišljenić, Roko",
          title: "Izmišljeni rad",
          year: "2025",
          doi: "10.99999/izmisljeni",
        },
        provenance: { url: "https://doi.org/10.99999/izmisljeni", label: "Crossref" },
      },
    });
  });

  it.each([
    "",
    "year=2025",
    "title=",
    "doi=nije-doi",
    "doi=10.99999%2Fa&userId=demo",
    "doi=10.99999%2Fa&doi=10.99999%2Fb",
    "title=x&year=20255",
    `title=${"x".repeat(1001)}`,
  ])("refuses the query %j without egress", async (query) => {
    const { send, fetcher } = await open();
    expect((await send("verify-existence", query)).status).toBe(422);
    expect((await send("enrich", query)).status).toBe(422);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses a missing cookie without egress", async () => {
    const { send, fetcher } = await open();
    expect((await send("verify-existence", QUERY, { cookie: "" })).status).toBe(401);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    [{ expired: true }, DEVELOPMENT, 401],
    [{ role: "teacher" }, DEVELOPMENT, 403],
    [{ slug: "izmisljeni-fakultet" }, DEVELOPMENT, 403],
    [{}, { ...DEVELOPMENT, NODE_ENV: "production" }, 503],
    [{}, { ...DEVELOPMENT, DUCTUS_AUTH_PROVIDER: "aai-eduhr" }, 503],
    [{}, { ...DEVELOPMENT, ["SOURCE_LOOKUP_CONTACT"]: "invalid\nheader" }, 503],
  ] as const)("keeps egress closed for %j in %j", async (row, env, status) => {
    const { send, fetcher } = await open(row, env);
    expect((await send()).status).toBe(status);
    expect((await send("enrich")).status).toBe(status);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("says 503 when Crossref fails", async () => {
    const { send, fetcher } = await open();
    fetcher.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    const failed = await send();
    expect(failed.status).toBe(503);
    await expect(failed.json()).resolves.toMatchObject({ error: "unavailable" });
  });
});
