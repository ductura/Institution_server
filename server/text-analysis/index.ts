// Public interface of server/text-analysis; other folders import only this file. The
// sentence-role model (RAZ-3) has its own index, server/text-analysis/model/index.ts.
export { foldHr, wordsOf } from "./fold.ts";
export { ABBREVIATIONS, splitSentences, type Sentence } from "./split.ts";
export { ENDINGS, stemHr } from "./stem.ts";
