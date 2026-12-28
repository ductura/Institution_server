import { readdirSync, readFileSync } from "node:fs";

import { expect, it } from "vitest";

import {
  SIMILARITY_ANSWER as DONE,
  SIMILARITY_SOURCE_ID as ID,
} from "../../../test-support/similarity/index.ts";
import { createSimilarityClient, similarityAnswerOf } from "./index.ts";

// PODUDARNOST-SRV: the agreed answer of the service in our words; that the result
// is the contract's is checked in server/http/work-similarity. Fictional data.
const reportWith = (change: object) => {
  const answer = similarityAnswerOf({ ...DONE, ...change });
  if (answer.state !== "done") throw new Error(answer.state);
  return answer.report as Record<string, never[]>;
};
const matchWith = (change: object) =>
  reportWith({
    izvjestaj: {
      ...DONE.izvjestaj,
      podudaranja: [{ ...DONE.izvjestaj.podudaranja[0], ...change }],
    },
  }).matches![0];

it("gives a report in our words", () => {
  expect(similarityAnswerOf(DONE)).toMatchObject({
    report: {
      percent: 87.5,
      notCompared: [{ kind: "footnote" }],
      matches: [{ copy: { part: "page", fragment: "ductura-n0" }, same: [{ start: 6, end: 53 }] }],
    },
  });
});

it("names the copy to open: a page of a PDF, a page of the web or none", () => {
  const none = { sidroIzvora: undefined };
  expect(matchWith({ sidroIzvora: "page=4", stranicaIzvora: 4 })).toMatchObject({
    copy: { part: "pdf", fragment: "page=4" },
    source: { page: 4 },
  });
  expect(matchWith({ ...none, stranicaIzvora: 2 })).toMatchObject({
    copy: { part: "pdf", fragment: "page=2" },
  });
  expect(matchWith({ ...none, odlomakIzvora: null })).toMatchObject({ copy: null, source: null });
});

it("gives the works of the bibliography that are in the list, or null without the list", () => {
  const { literatura } = DONE;
  expect(similarityAnswerOf(DONE)).toMatchObject({
    report: {
      references: {
        entries: 2,
        foreign: "done",
        found: [
          {
            title: "Cvatnja kadulje na otocima",
            year: 2019,
            otherYear: true,
            retraction: { kind: "retracted", date: "2020-02-06", url: "https://doi.example/r" },
          },
        ],
      },
    },
  });
  const [work] = literatura.nadeno;
  const domestic = { stavki: 2, nadeno: [{ ...work, povlacenje: undefined }] };
  expect(reportWith({ literatura: domestic })).toMatchObject({
    references: { foreign: "off", found: [{ retraction: null }] },
  });
  expect(() => reportWith({ literatura: { ...literatura, strani: "tajno" } })).toThrow(
    "unexpected literatura.strani",
  );
  const unknown = { ...work, povlacenje: { vrsta: "tajno" } };
  expect(() => reportWith({ literatura: { ...literatura, nadeno: [unknown] } })).toThrow(
    "unexpected literatura.povlacenje.vrsta",
  );
  expect(reportWith({ literatura: null })).toMatchObject({ references: null });
  expect(reportWith({ literatura: undefined })).toMatchObject({ references: null });
  const bad = { ...literatura.nadeno[0], url: "javascript:alert(1)" };
  expect(reportWith({ literatura: { ...literatura, nadeno: [bad] } })).toMatchObject({
    references: { entries: 2, found: [] },
  });
});

it("leaves out an excluded source and an address that is not of the web", () => {
  const [source] = DONE.izvori;
  const { sources } = reportWith({
    izvori: [
      { ...source, poveznica: "javascript:alert(1)" },
      { ...source, iskljucen: true },
    ],
  });
  expect(sources).toHaveLength(1);
  expect(sources![0]).toMatchObject({ url: null });
});

it("gives the first result while the internet is still searched, and says that it runs", () => {
  const web = { odlomaka: 3, nepretrazeno: 3, stranica: 1, cijeliWeb: false, traje: true };
  const first = { ...DONE, stanje: "u-obradi", web };
  expect(similarityAnswerOf(first)).toMatchObject({
    state: "done",
    report: { internet: { running: true, passages: 3, notSearched: 3 } },
  });
  // A report kept from an earlier check is not the result of the one that runs.
  expect(similarityAnswerOf({ ...DONE, stanje: "u-obradi" })).toEqual({ state: "running" });
  expect(similarityAnswerOf({ stanje: "u-obradi", raniji: null })).toEqual({ state: "running" });
  expect(reportWith({ web: { ...web, traje: undefined } })).toMatchObject({
    internet: { running: false },
  });
});

it("says why there is no report, never 0 %", () => {
  expect(similarityAnswerOf({ stanje: "nema" })).toEqual({ state: "none" });
  expect(similarityAnswerOf({ stanje: "u-redu" })).toEqual({ state: "running" });
  expect(similarityAnswerOf({ stanje: "nije-uspjelo" })).toEqual({ state: "failed" });
  expect(similarityAnswerOf({ stanje: "gotovo", promijenjen: true })).toEqual({
    state: "outdated",
  });
  expect(
    similarityAnswerOf({ stanje: "gotovo", izvjestaj: null, razlogNecitanja: "bez-teksta" }),
  ).toEqual({ state: "unreadable", reason: "too_little_text" });
  expect(
    similarityAnswerOf({
      stanje: "gotovo",
      izvjestaj: { stanje: "nije-provjeren", postotak: null },
    }),
  ).toEqual({ state: "unreadable", reason: "too_little_text" });
});

it("refuses another answer by the name of the field, never its value", () => {
  expect(() => similarityAnswerOf({ stanje: "tajni tekst" })).toThrow("unexpected stanje");
  expect(() => similarityAnswerOf({ ...DONE, tekst: 7 })).toThrow("unexpected tekst");
});

const SUBJECT = {
  institutionId: "i",
  userId: "u",
  relation: "teacher",
  submitted: true,
  workId: "rad#3",
  docx: Buffer.from("PK"),
} as const;
const NEVER = new AbortController().signal;

function clientOver(response: Response) {
  const sent: { url: string; init: RequestInit }[] = [];
  const client = createSimilarityClient({
    origin: "http://servis:1",
    secret: "s".repeat(32),
    fetch: async (url, init) => {
      sent.push({ url, init });
      return response;
    },
  });
  return { client, sent };
}

it("sends the text and the relation with the secret and follows no redirect", async () => {
  const { client, sent } = clientOver(Response.json({ stanje: "nema" }));
  expect(await client.read(SUBJECT, NEVER)).toEqual({ state: "none" });
  expect(sent[0]!.url).toBe("http://servis:1/ugradnja/v1/stanje");
  expect(sent[0]!.init).toMatchObject({
    redirect: "error",
    headers: { authorization: `Bearer ${"s".repeat(32)}` },
  });
  expect(JSON.parse(sent[0]!.init.body as string)).toEqual({
    ustanovaId: "i",
    osobaId: "u",
    odnos: "nastavnik",
    predan: true,
    radId: "rad#3",
    datoteka: "UEs=",
  });
});

it("reads when to ask again, and a refusal is an error without the answer", async () => {
  const headers = { "retry-after": "240" };
  const soon = clientOver(new Response("{}", { status: 429, headers }));
  expect(await soon.client.start(SUBJECT, NEVER)).toEqual({ status: "too_soon", retryAfter: 240 });
  const refused = clientOver(new Response("tajna", { status: 401 }));
  await expect(refused.client.start(SUBJECT, NEVER)).rejects.toThrow("provjera answered 401");
});

it("gives a copy of the asked type only", async () => {
  const html = () =>
    new Response("<p>", { headers: { "content-type": "text/html; charset=utf-8" } });
  const copy = await clientOver(html()).client.source(SUBJECT, ID, "page", NEVER);
  expect(copy?.type).toBe("text/html");
  await expect(clientOver(html()).client.source(SUBJECT, ID, "pdf", NEVER)).rejects.toThrow();
  const missing = clientOver(new Response("", { status: 404 }));
  expect(await missing.client.source(SUBJECT, ID, "page", NEVER)).toBeNull();
});

it("has no address and no fetch of its own", () => {
  const dir = new URL("./", import.meta.url);
  const own = readdirSync(dir).filter((file) => /(?<!\.test)\.ts$/u.test(file));
  expect(own).toHaveLength(3);
  for (const file of own) {
    const text = readFileSync(new URL(file, dir), "utf8");
    expect(text).not.toMatch(/https?:\/\/[a-z0-9]|(?<![.\w])fetch\s*\(|globalThis\.fetch|node:/u);
  }
});
