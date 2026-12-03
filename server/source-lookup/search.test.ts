import { describe, expect, it, vi } from "vitest";

import { createSourceLookup, createSourceSearch, parseSourceQuery } from "./index.ts";

const ITEMS = {
  message: {
    items: [
      {
        ["DOI"]: "10.99999/izmisljeni",
        title: ["Izmišljeni članak"],
        type: "journal-article",
        author: [{ family: "Izmišljenić", given: "Roko" }],
        issued: { "date-parts": [[2025]] },
        "container-title": ["Izmišljeni časopis"],
      },
      { ["DOI"]: "10.99999/bez-naslova", title: [] },
      "nije zapis",
    ],
  },
};

describe("parseSourceQuery", () => {
  it.each([
    ["  izmišljeni \n\t rad ", "izmišljeni rad"],
    ["ab", null],
    ["   a  b ", "a b"],
    ["   a   ", null],
    ["x".repeat(301), null],
    ["a\u0000b​c", "a b c"],
  ])("%j -> %j", (raw, expected) => {
    expect(parseSourceQuery(raw)).toBe(expected);
  });
});

describe("createSourceSearch", () => {
  it("asks only the fixed Crossref address and keeps valid records", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(ITEMS));
    const search = createSourceSearch("operater@example.invalid", { fetcher });
    expect(await search("izmišljeni rad & više")).toEqual({
      kind: "found",
      hits: [
        {
          doi: "10.99999/izmisljeni",
          source: {
            type: "article",
            title: "Izmišljeni članak",
            authors: [{ name: "Roko Izmišljenić", given: "Roko", family: "Izmišljenić" }],
            year: 2025,
            journal: "Izmišljeni časopis",
          },
        },
      ],
    });
    const [url, init] = fetcher.mock.calls[0] ?? [];
    const parsed = new URL(String(url));
    expect(parsed.origin + parsed.pathname).toBe("https://api.crossref.org/works");
    expect(parsed.searchParams.get("query.bibliographic")).toBe("izmišljeni rad & više");
    expect(parsed.searchParams.get("rows")).toBe("10");
    expect(init).toMatchObject({
      redirect: "error",
      headers: { "user-agent": "Ductura (operater@example.invalid)" },
    });
  });

  it("answers an empty list, limits repeats and maps failures", async () => {
    let clock = 0;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ message: { items: [] } }))
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValueOnce(Response.json({ message: {} }));
    const search = createSourceSearch("operater@example.invalid", { fetcher, now: () => clock });
    expect(await search("izmišljeno")).toEqual({ kind: "found", hits: [] });
    expect(await search("izmišljeno")).toEqual({ kind: "limited", retryAfter: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    clock = 1000;
    expect(await search("izmišljeno")).toEqual({ kind: "unavailable" });
    clock = 2000;
    expect(await search("izmišljeno")).toEqual({ kind: "unavailable" });
  });

  it("shares the Crossref limit with the DOI lookup, not with Open Library", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({}));
    const crossrefGate = { at: 0 };
    const options = { fetcher, now: () => 0, crossrefGate };
    const search = createSourceSearch("operater@example.invalid", options);
    const lookup = createSourceLookup("operater@example.invalid", options);
    await search("izmišljeno");
    expect(await lookup({ kind: "doi", value: "10.99999/x" })).toEqual({
      kind: "limited",
      retryAfter: 1,
    });
    await lookup({ kind: "isbn", value: "9780000000422" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("times out", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const search = createSourceSearch("operater@example.invalid", { fetcher, timeoutMs: 10 });
    expect(await search("izmišljeno")).toEqual({ kind: "timeout" });
  });
});
