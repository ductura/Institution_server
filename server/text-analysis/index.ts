// Public interface of server/domain/sentences; other folders import only this file.
export { foldHr, wordsOf } from "./fold.ts";
export { ABBREVIATIONS, splitSentences, type Sentence } from "./split.ts";
export { ENDINGS, stemHr } from "./stem.ts";
