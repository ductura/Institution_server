// The text tools this area reads a work with. They come from server/text-analysis
// (RAZ-2-RECENICE-SRV, the Studentska session's lane, ductura/Institution_server#1736),
// so this area never splits sentences, folds or stems itself; the caller passes them in
// (agreed on Ductus#2074, PITANJA-ZA-NASTAVNIKA-BEZ-AI). The shapes are those of
// server/text-analysis: `{ splitSentences, foldHr, wordsOf, stemHr }`.

/** One sentence of a block; `start` and `end` count code points of the block's text, `end` exclusive. */
export type Sentence = { start: number; end: number; text: string };

export type TextTools = {
  splitSentences: (text: string) => Sentence[];
  /** The comparison form: lower case, diacritics removed, "đ" as "dj". */
  fold: (text: string) => string;
  /** The words of a text in folded form, in order. */
  words: (text: string) => string[];
  /** The stem of one word, folded. */
  stem: (word: string) => string;
};
