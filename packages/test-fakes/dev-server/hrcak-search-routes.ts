// The search of Hrcak on the dev fake server (sources.hrcak-search.post; HR-1).
// As the production server will answer: access first (401, then 403 for anyone
// but a student of an institution that has the search), and only then the
// switch of the platform, off by default, so a refusal never tells whether the
// list exists. Switched on, it knows the invented articles of the contract's
// "found" vector. Nothing here calls Hrcak and nothing keeps the text.
import type { Operations } from "../../contracts/index.ts";
import { successBody } from "./contract.ts";
import type { Handlers } from "./server.ts";

type Answer = Operations["sources.hrcak-search.post"]["success"]["body"];

/** Case, accents and the way a letter is composed make no difference; đ has no decomposition. */
const fold = (text: string): string =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("đ", "d");

export const HRCAK_SEARCH_HANDLERS: Handlers = {
  "sources.hrcak-search.post": ({ state, account, body }) => {
    if (account === null) return { error: "unauthorized" };
    const query = body.query
      .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ")
      .replace(/\s+/gu, " ")
      .trim();
    if (query.length < 3) return { error: "invalid_input" };
    if (!account.roles.includes("student") || !state.hrcakSearch.institution)
      return { error: "forbidden" };
    if (!state.hrcakSearch.platform) return { error: "unavailable" };
    const all = successBody("sources.hrcak-search.post") as Answer;
    const results = all.results.filter(({ source }) =>
      [source.title, source.journal ?? "", ...source.authors.map((author) => author.name)].some(
        (text) => fold(text).includes(fold(query)),
      ),
    );
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { ...all, results },
    };
  },
};
