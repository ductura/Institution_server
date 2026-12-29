import { describe, expect, it, vi } from "vitest";

import {
  CITATION_CACHE_TTL_MS,
  createCitationCheck,
  normalizeDoi,
  retractionFromWork,
  titleSimilarity,
  verdictFromCandidates,
} from "./citation-check.ts";

const WORK = {
  ["DOI"]: "10.99999/izmisljeni",
  title: ["Izmišljeni rad o izmišljenom"],
  author: [{ family: "Izmišljenić", given: "Roko" }],
  issued: { "date-parts": [[2025]] },
  "container-title": ["Izmišljeni časopis"],
};

function open(responses: Array<Response | Error>, clock = { t: 0 }) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next ?? new Response("{}", { status: 500 });
  });
  const check = createCitationCheck("operater@example.invalid", {
    fetcher,
    now: () => clock.t,
  });
  return { check, fetcher, clock };
}

describe("citation check pure parts", () => {
  it("normalizes a DOI link to the bare DOI", () => {
    expect(normalizeDoi(" https://doi.org/10.99999/X. ")).toBe("10.99999/X");
    expect(normalizeDoi("doi: 10.99999/x")).toBe("10.99999/x");
  });

  it("scores equal titles 1 and unrelated ones low", () => {
    expect(titleSimilarity("Izmišljeni rad", "izmisljeni RAD")).toBe(1);
    expect(titleSimilarity("Izmišljeni rad", "Potpuno drugi naslov")).toBeLessThan(0.6);
  });

  it("reads a retraction from updated-by only, a full one first", () => {
    const retraction = retractionFromWork({
      "updated-by": [
        { type: "expression_of_concern", source: "publisher", ["DOI"]: "10.99999/b" },
        {
          type: "retraction",
          source: "retraction-watch",
          ["DOI"]: "10.99999/a",
          updated: { "date-time": "2025-01-02T00:00:00Z" },
        },
      ],
    });
    expect(retraction).toEqual({
      kind: "retracted",
      source: "retraction-watch",
      noticeDoi: "10.99999/a",
      date: "2025-01-02",
    });
    expect(retractionFromWork({ "update-to": [{ type: "retraction" }] })).toBeNull();
    expect(retractionFromWork({ "updated-by": [{ type: "correction" }] })).toBeNull();
  });

  it("gives not-found without a title and weak between 0.6 and 0.8", () => {
    expect(verdictFromCandidates({}, [WORK]).verdict).toBe("not-found");
    expect(verdictFromCandidates({ title: "Izmišljeni rad o izmišljenom" }, [WORK]).verdict).toBe(
      "found",
    );
    expect(verdictFromCandidates({ title: "Izmišljeni rad o nečem" }, [WORK]).verdict).toBe("weak");
    expect(verdictFromCandidates({ title: "Potpuno drugi naslov" }, [WORK]).verdict).toBe(
      "not-found",
    );
  });
});

describe("verify", () => {
  it("finds a DOI and sends only the DOI to the fixed address, without redirects", async () => {
    const { check, fetcher } = open([Response.json({ message: WORK })]);
    expect(await check.verify({ doi: "https://doi.org/10.99999/izmisljeni" })).toEqual({
      kind: "answer",
      verdict: "found",
      doiResolved: true,
    });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.crossref.org/works/10.99999%2Fizmisljeni");
    expect(init?.redirect).toBe("error");
  });

  it("reports a retraction on a found DOI", async () => {
    const { check } = open([
      Response.json({
        message: {
          ...WORK,
          "updated-by": [{ type: "retraction", source: "publisher", ["DOI"]: "10.99999/n" }],
        },
      }),
    ]);
    const result = await check.verify({ doi: "10.99999/izmisljeni" });
    expect(result).toMatchObject({ verdict: "found", retraction: { kind: "retracted" } });
  });

  it("answers not-found for a 404 DOI, and keeps that answer for the TTL only", async () => {
    const { check, fetcher, clock } = open([
      new Response("{}", { status: 404 }),
      new Response("{}", { status: 404 }),
      new Response("{}", { status: 404 }),
      new Response("{}", { status: 404 }),
    ]);
    const ref = { doi: "10.99999/nema" };
    expect(await check.verify(ref)).toEqual({
      kind: "answer",
      verdict: "not-found",
      doiResolved: false,
    });
    clock.t = 5000;
    await check.verify(ref);
    expect(fetcher).toHaveBeenCalledTimes(2);
    clock.t = CITATION_CACHE_TTL_MS + 5000;
    await check.verify(ref);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("searches by title and sends no more than the reference", async () => {
    const { check, fetcher } = open([Response.json({ message: { items: [WORK] } })]);
    const result = await check.verify({ title: "Izmišljeni rad o izmišljenom", year: "2025" });
    expect(result).toMatchObject({ verdict: "found" });
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(url.origin + url.pathname).toBe("https://api.crossref.org/works");
    expect(url.searchParams.get("query.bibliographic")).toBe("Izmišljeni rad o izmišljenom 2025");
  });

  it("lowers a missing domestic reference to not-indexed", async () => {
    const { check } = open([Response.json({ message: { items: [] } })]);
    expect(
      await check.verify({ title: "Izmišljeni zbornik radova Sveučilišta u Zagrebu" }),
    ).toMatchObject({
      verdict: "not-indexed",
    });
  });

  it("limits a second call within a second and does not cache failures", async () => {
    const { check, clock } = open([
      new Response("{}", { status: 500 }),
      Response.json({ message: WORK }),
    ]);
    expect(await check.verify({ doi: "10.99999/a" })).toEqual({ kind: "unavailable" });
    expect(await check.verify({ doi: "10.99999/b" })).toEqual({ kind: "limited", retryAfter: 1 });
    clock.t = 1500;
    expect(await check.verify({ doi: "10.99999/a" })).toMatchObject({
      kind: "answer",
      verdict: "found",
    });
  });

  it("answers timeout when Crossref does not answer in time", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const check = createCitationCheck("operater@example.invalid", { fetcher, timeoutMs: 20 });
    expect(await check.verify({ doi: "10.99999/a" })).toEqual({ kind: "timeout" });
  });

  it("is unavailable for a network error or a malformed answer", async () => {
    const { check, clock } = open([new Error("down"), Response.json({ nothing: true })]);
    expect(await check.verify({ title: "Izmišljeni rad" })).toEqual({ kind: "unavailable" });
    clock.t = 2000;
    expect(await check.verify({ title: "Izmišljeni rad dva" })).toEqual({ kind: "unavailable" });
  });
});

const ALEX = { ["display_name"]: "Izmišljeni rad o izmišljenom", ["publication_year"]: 2025 };

describe("verify with OpenAlex (LIT-PROVJERA-POSTOJANJA-SRV)", () => {
  it("finds in OpenAlex a DOI Crossref does not hold, sending only the DOI", async () => {
    const { check, fetcher } = open([
      new Response("{}", { status: 404 }),
      Response.json({ ...ALEX, ["is_retracted"]: false }),
    ]);
    const result = await check.verify({ doi: "10.99999/datacite", title: "Tajni naslov rada" });
    expect(result).toEqual({
      kind: "answer",
      verdict: "found",
      doiResolved: true,
      matchedTitle: ALEX.display_name,
    });
    const url = String(fetcher.mock.calls[1]?.[0]);
    expect(url.startsWith("https://api.openalex.org/works/doi:10.99999/datacite?")).toBe(true);
    expect(url).not.toContain("Tajni");
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ redirect: "error" });
  });

  it("marks a work OpenAlex flags as retracted although Crossref has no notice", async () => {
    const { check } = open([
      Response.json({ message: WORK }),
      Response.json({ ...ALEX, ["is_retracted"]: true }),
    ]);
    const result = await check.verify({ doi: "10.99999/izmisljeni" });
    expect(result).toMatchObject({
      verdict: "found",
      retraction: { kind: "retracted", source: "openalex" },
    });
  });

  it("does not ask OpenAlex again when Crossref already has the retraction notice", async () => {
    const { check, fetcher } = open([
      Response.json({
        message: { ...WORK, "updated-by": [{ type: "retraction", source: "retraction-watch" }] },
      }),
    ]);
    const result = await check.verify({ doi: "10.99999/izmisljeni" });
    expect(result).toMatchObject({ verdict: "found", retraction: { source: "retraction-watch" } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("reads the retraction of the best Crossref candidate of a title search", async () => {
    const { check } = open([
      Response.json({
        message: {
          items: [{ ...WORK, "updated-by": [{ type: "withdrawal", source: "publisher" }] }],
        },
      }),
      Response.json({ results: [{ ...ALEX, ["is_retracted"]: false }] }),
    ]);
    const result = await check.verify({ title: "Izmišljeni rad o izmišljenom", year: "2025" });
    expect(result).toMatchObject({ verdict: "found", retraction: { kind: "retracted" } });
  });

  it("finds a title in OpenAlex when Crossref does not, and keeps not-found when neither does", async () => {
    const found = open([
      Response.json({ message: { items: [] } }),
      Response.json({ results: [{ ...ALEX, ["is_retracted"]: false }] }),
    ]);
    expect(await found.check.verify({ title: "Izmišljeni rad o izmišljenom" })).toMatchObject({
      verdict: "found",
      matchedTitle: ALEX.display_name,
    });
    const url = new URL(String(found.fetcher.mock.calls[1]?.[0]));
    expect(url.origin + url.pathname).toBe("https://api.openalex.org/works");
    expect(url.searchParams.get("search")).toBe("Izmišljeni rad o izmišljenom");

    const none = open([
      Response.json({ message: { items: [] } }),
      Response.json({
        results: [{ ["display_name"]: "Potpuno drugi naslov", ["is_retracted"]: true }],
      }),
    ]);
    expect(await none.check.verify({ title: "Izmišljeni rad o izmišljenom" })).toMatchObject({
      verdict: "not-found",
    });
  });

  it("keeps the Crossref answer, without caching it, when OpenAlex does not answer", async () => {
    const { check, fetcher, clock } = open([
      Response.json({ message: WORK }),
      new Response("{}", { status: 500 }),
      Response.json({ message: WORK }),
      Response.json({ ...ALEX, ["is_retracted"]: true }),
    ]);
    const ref = { doi: "10.99999/izmisljeni" };
    expect(await check.verify(ref)).toMatchObject({ verdict: "found" });
    clock.t = 5000;
    expect(await check.verify(ref)).toMatchObject({ retraction: { source: "openalex" } });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
});

describe("enrich", () => {
  it("keeps a group author given only by name, and the long author list the contract allows", async () => {
    const authors = Array.from({ length: 50 }, (_, i) => ({
      family: `Izmišljenić${i}`,
      given: "Roko",
    }));
    const { check } = open([
      Response.json({
        message: { ...WORK, author: [{ name: "Izmišljeni istraživački konzorcij" }, ...authors] },
      }),
    ]);
    const result = await check.enrich({ doi: "10.99999/izmisljeni" });
    const text = result.kind === "answer" ? result.candidate?.fields.authors : undefined;
    expect(text?.startsWith("Izmišljeni istraživački konzorcij; Izmišljenić0, Roko")).toBe(true);
    expect(text?.split("; ")).toHaveLength(50);
    expect(text!.length).toBeGreaterThan(1000);
  });

  it("compares non-Latin titles and does not share a cache entry between them", async () => {
    expect(titleSimilarity("Первое исследование", "первое Исследование")).toBe(1);
    expect(titleSimilarity("Первое исследование", "Другая книга")).toBeLessThan(0.6);
    const first = { ...WORK, title: ["Первое исследование"] };
    const { check, fetcher, clock } = open([
      Response.json({ message: { items: [first] } }),
      Response.json({ message: { items: [] } }),
    ]);
    expect(await check.enrich({ title: "Первое исследование" })).toMatchObject({
      candidate: { score: 1 },
    });
    clock.t = 2000;
    expect(await check.enrich({ title: "Другая книга" })).toEqual({
      kind: "answer",
      candidate: null,
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("keeps word boundaries in the cache key: 'Now here' and 'Nowhere' are separate entries", async () => {
    const { check, fetcher, clock } = open([
      Response.json({ message: { items: [] } }),
      Response.json({ message: { items: [] } }),
    ]);
    await check.enrich({ title: "Now here" });
    clock.t = 2000;
    await check.enrich({ title: "Nowhere" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    clock.t = 4000;
    await check.enrich({ title: "NOW  here!" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("returns the Crossref fields of a DOI with an exact score and its provenance", async () => {
    const { check } = open([Response.json({ message: WORK })]);
    expect(await check.enrich({ doi: "10.99999/izmisljeni" })).toEqual({
      kind: "answer",
      candidate: {
        provider: "crossref",
        score: 1,
        fields: {
          authors: "Izmišljenić, Roko",
          title: "Izmišljeni rad o izmišljenom",
          year: "2025",
          container: "Izmišljeni časopis",
          doi: "10.99999/izmisljeni",
        },
        provenance: { url: "https://doi.org/10.99999/izmisljeni", label: "Crossref" },
      },
    });
  });

  it("picks the best of the title candidates, null when there is none", async () => {
    const other = { ...WORK, ["DOI"]: "10.99999/drugi", title: ["Sasvim drugi naslov"] };
    const { check, clock } = open([
      Response.json({ message: { items: [other, WORK] } }),
      Response.json({ message: { items: [] } }),
    ]);
    const best = await check.enrich({ title: "Izmišljeni rad o izmišljenom" });
    expect(best).toMatchObject({ candidate: { fields: { doi: "10.99999/izmisljeni" }, score: 1 } });
    clock.t = 2000;
    expect(await check.enrich({ title: "Nepostojeći naslov" })).toEqual({
      kind: "answer",
      candidate: null,
    });
  });

  it("answers null for a DOI Crossref does not know", async () => {
    const { check } = open([new Response("{}", { status: 404 })]);
    expect(await check.enrich({ doi: "10.99999/nema" })).toEqual({
      kind: "answer",
      candidate: null,
    });
  });
});

describe("publication notice dates", () => {
  function notice(updated: unknown) {
    return retractionFromWork({
      "updated-by": [{ type: "withdrawal", source: "publisher", ["DOI"]: "10.99999/a", updated }],
    });
  }

  it.each([
    { parts: [2025], date: "2025" },
    { parts: [2024, 2], date: "2024-02" },
    { parts: [2024, 2, 29], date: "2024-02-29" },
    { parts: [1900, 2, 29], date: "" },
    { parts: [2000, 2, 29], date: "2000-02-29" },
    { parts: [2023, 2, 29], date: "" },
    { parts: [2024, 4, 31], date: "" },
    { parts: [2025, 0], date: "" },
    { parts: [2024, 13, 1], date: "" },
    { parts: [2024, 1, 0], date: "" },
    { parts: [2024, 1, 1, 1], date: "" },
    { parts: [2024, 1.5], date: "" },
    { parts: ["2024"], date: "" },
    { parts: [0], date: "" },
    { parts: [], date: "" },
  ])("keeps the withdrawal and the supported precision for $parts", ({ parts, date }) => {
    expect(notice({ "date-parts": [parts] })).toEqual({
      kind: "retracted",
      source: "publisher",
      noticeDoi: "10.99999/a",
      date,
    });
  });

  it.each([
    ["2024-02-29T00:01:02.321+14:00", "2024-02-29"],
    ["2024-02-29T23:59:59-11:00", "2024-02-29"],
    ["2024-02-29", "2024-02-29"],
    ["2024-02", "2024-02"],
    ["2024", "2024"],
    ["2024-04-31T12:00:00Z", ""],
    ["2023-02-29T12:00:00Z", ""],
    ["2024-02-29T24:61:01Z", ""],
    ["2024-02-29T11:00:00+15:01", ""],
    ["2024-02-29suffix", ""],
  ])("validates %s without shifting to a UTC day", (stamp, date) => {
    expect(notice({ "date-time": stamp })?.date).toBe(date);
  });

  it("uses the more precise compatible date and abstains on disagreement", () => {
    const date = (stamp: string, parts: number[]) =>
      notice({ "date-time": stamp, "date-parts": [parts] })?.date;
    expect(date("2024-02-29T12:00:00Z", [2024])).toBe("2024-02-29");
    expect(date("2024-02", [2024, 2, 29])).toBe("2024-02-29");
    expect(date("2024-02-29", [2024, 3])).toBe("");
    expect(date("2024-02-29", [2024, 2, 28])).toBe("");
    expect(date("bad", [2024, 2])).toBe("2024-02");
  });

  it("keeps the chosen notice intact without borrowing the other notice's date", () => {
    const one = { type: "expression_of_concern", updated: { "date-parts": [[2024]] } };
    const two = { type: "partial_retraction", updated: { "date-parts": [[2024, 4, 31]] } };
    for (const pair of [
      [one, two],
      [two, one],
    ]) {
      expect(retractionFromWork({ "updated-by": pair })).toMatchObject({
        kind: "partial",
        date: "",
      });
    }
  });
});
