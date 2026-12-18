// PITANJA-ZA-NASTAVNIKA-BEZ-AI, phase 1 (Daniel 18. 12. 2026., Ductus#2074 c.7846530473):
// fixed rules that find the places of a work worth a question from the teacher. The
// work is read only while the suggestions are made; nothing of its text is kept. The
// rules read the text alone, never the writing process (PRODUCT §5 rule 13), and say
// nothing about who wrote it (rules 1-3): every question is about the content.
//
// Every rule reads the folded form (server/text-analysis foldHr), so a work written
// without diacritics gets the same questions. The Croatian words the rules look for
// are data in lexicon-hr.json, folded the same way when the rules are built.
import {
  type QuestionAnchor,
  type QuestionCandidate,
  type QuestionKind,
  type QuestionParams,
} from "./kinds.ts";
import lexicon from "./lexicon-hr.json" with { type: "json" };
import { type Sentence, type TextTools } from "./text-tools.ts";

/** One block of the work in document order, as server/domain textBlocksOf gives it. */
export type WorkBlock = { kind: string; text: string };

/** The longest quote a question carries; a longer sentence is cut at a word and ends with "…". */
export const MAX_QUOTE = 160;
/** How many undefined terms and terms new in the conclusion are suggested at most. */
export const MAX_TERMS = 3;
/** The shortest word, in letters, that can be the term of a question. */
const MIN_TERM = 6;

// A rendered in-text citation (contract §9.1): "(Horvat, 2019)", "(2019a)", "(Horvat i sur., 2019, str. 4)" or "[3]", "[2-5]".
const CITATION = /\([^()]*\b(?:1[5-9]|20)\d{2}[a-z]?\b[^()]*\)|\[\d+(?:\s*[-–,]\s*\d+)*\]/u;
const CITATIONS = new RegExp(CITATION.source, "gu");
const LETTERS = /^\p{L}+$/u;
// A written token: letters, digits and the combining marks between them, so a text in NFD form
// ("c" followed by a caron) keeps a word whole. Folding never joins or splits across the characters
// outside a token, so the words of a text are the words of its tokens, in order.
const WRITTEN_TOKEN = /[\p{L}\p{N}\p{M}]+/gu;

/** Each folded word of `text` with the token it was written as, shown NFC and in lower case. */
export function writtenWords(text: string, tools: TextTools): { word: string; written: string }[] {
  const out: { word: string; written: string }[] = [];
  for (const token of text.match(WRITTEN_TOKEN) ?? []) {
    const written = token.normalize("NFC").toLocaleLowerCase("hr");
    for (const word of tools.words(token)) out.push({ word, written });
  }
  return out;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

type Rules = {
  research: RegExp;
  number: RegExp;
  absolute: RegExp;
  step: RegExp;
  definition: RegExp;
  conclusionHeading: RegExp;
  common: ReadonlySet<string>;
};

function rulesOf(tools: TextTools): Rules {
  const any = (items: readonly string[]) => items.map((i) => escape(tools.fold(i))).join("|");
  const whole = (items: readonly string[]) => `(?:^|[^\\p{L}])(?:${any(items)})(?![\\p{L}])`;
  return {
    research: new RegExp(
      `(?:^|[^\\p{L}])(?:(?:${any(lexicon.researchSubjects)})\\s+(?:su\\s+)?(?:${any(lexicon.researchVerbs)})|${any(lexicon.researchPhrases)})(?![\\p{L}])`,
      "u",
    ),
    number: new RegExp(
      `\\d+(?:[.,]\\d+)?\\s*(?:%|(?:${any(lexicon.percentWords)})(?![\\p{L}]))|\\d+[.,]\\d+|\\d+\\s*(?:${any(lexicon.numberUnits)})`,
      "u",
    ),
    absolute: new RegExp(whole(lexicon.absolute), "u"),
    step: new RegExp(
      `^(?:${any(lexicon.conclusionStarts)})(?![\\p{L}])|${whole(lexicon.conclusionPhrases)}`,
      "u",
    ),
    definition: new RegExp(`(?:^|[^\\p{L}])(?:${any(lexicon.definitionMarks)})`, "u"),
    conclusionHeading: new RegExp(any(lexicon.conclusionHeadings), "u"),
    common: new Set(lexicon.common.map((w) => tools.fold(w))),
  };
}

type Located = Sentence & { block: number; heading: boolean; folded: string };

function sentencesOf(blocks: readonly WorkBlock[], tools: TextTools): Located[] {
  return blocks.flatMap((b, block) =>
    tools
      .splitSentences(b.text)
      .filter((s) => s.text.trim() !== "")
      .map((s) => ({
        ...s,
        block,
        heading: b.kind === "heading",
        folded: tools.fold(s.text.trim()),
      })),
  );
}

/** The sentence as a question quotes it: whitespace folded, cut at a word past MAX_QUOTE code points. */
export function quoteOf(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  if ([...flat].length <= MAX_QUOTE) return flat;
  const cut = [...flat].slice(0, MAX_QUOTE - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space > MAX_QUOTE / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const candidate = (
  kind: QuestionKind,
  params: QuestionParams,
  anchor: QuestionAnchor,
): QuestionCandidate => ({
  kind,
  messageKey: `teacherQuestions.${kind}`,
  params,
  anchor,
});
const anchorOf = (s: Located): QuestionAnchor => ({ block: s.block, start: s.start, end: s.end });

/** The kind one sentence triggers by itself, or null; the kinds are tried in QUESTION_KINDS order. */
function sentenceKind(s: Located, rules: Rules): QuestionKind | null {
  if (s.heading) return null;
  const cited = CITATION.test(s.folded);
  if (!cited && rules.research.test(s.folded)) return "unsourcedResearch";
  if (!cited && rules.number.test(s.folded.replace(CITATIONS, " "))) return "unsourcedNumber";
  if (rules.absolute.test(s.folded)) return "absoluteClaim";
  if (rules.step.test(s.folded)) return "conclusionStep";
  return null;
}

type Term = {
  stem: string;
  written: string;
  first: Located;
  count: number;
  sentences: Set<Located>;
};

/** The content words of the sentences, by stem, in order of first appearance. */
function termsOf(sentences: readonly Located[], tools: TextTools, rules: Rules): Map<string, Term> {
  const terms = new Map<string, Term>();
  for (const s of sentences) {
    for (const { word, written } of writtenWords(s.text, tools)) {
      if (word.length < MIN_TERM || !LETTERS.test(word) || rules.common.has(word)) continue;
      const stem = tools.stem(word);
      const known = terms.get(stem);
      if (known) {
        known.count += 1;
        known.sentences.add(s);
      } else {
        terms.set(stem, { stem, written, first: s, count: 1, sentences: new Set([s]) });
      }
    }
  }
  return terms;
}

/** Frequent terms of the body that no sentence defines: the question asks for the definition. */
function undefinedTerms(
  body: readonly Located[],
  tools: TextTools,
  rules: Rules,
): QuestionCandidate[] {
  const frequent = [...termsOf(body, tools, rules).values()]
    .filter((t) => t.count >= 3 && t.sentences.size >= 2)
    .sort(
      (a, b) => b.count - a.count || a.first.block - b.first.block || a.first.start - b.first.start,
    );
  const out: QuestionCandidate[] = [];
  for (const t of frequent) {
    if (out.length >= MAX_TERMS) break;
    const defined = [...t.sentences].some((s) => rules.definition.test(s.folded));
    if (!defined)
      out.push(
        candidate(
          "undefinedTerm",
          { term: t.written, quote: quoteOf(t.first.text) },
          anchorOf(t.first),
        ),
      );
  }
  return out;
}

/** Content terms of the conclusion that the work did not use before it. */
function newInConclusion(
  before: readonly Located[],
  conclusion: readonly Located[],
  tools: TextTools,
  rules: Rules,
): QuestionCandidate[] {
  const earlier = termsOf(before, tools, rules);
  const out: QuestionCandidate[] = [];
  for (const t of termsOf(conclusion, tools, rules).values()) {
    if (out.length >= MAX_TERMS) break;
    if (!earlier.has(t.stem))
      out.push(
        candidate(
          "newInConclusion",
          { term: t.written, quote: quoteOf(t.first.text) },
          anchorOf(t.first),
        ),
      );
  }
  return out;
}

type Section = { heading: number; title: string; words: number };

/** A section with less than a quarter of the median section's words, when the work has at least three. */
function thinSections(blocks: readonly WorkBlock[], tools: TextTools): QuestionCandidate[] {
  const sections: Section[] = [];
  blocks.forEach((b, i) => {
    if (b.kind === "heading") {
      if (b.text.trim() !== "") sections.push({ heading: i, title: b.text.trim(), words: 0 });
    } else if (sections.length > 0)
      sections[sections.length - 1]!.words += tools.words(b.text).length;
  });
  if (sections.length < 3) return [];
  const sorted = sections.map((s) => s.words).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  return sections
    .filter((s) => s.words * 4 < median)
    .map((s) =>
      candidate(
        "thinSection",
        { heading: quoteOf(s.title) },
        { block: s.heading, start: 0, end: [...blocks[s.heading]!.text].length },
      ),
    );
}

/**
 * Every candidate question for one work, in document order. One sentence gives at most
 * one sentence-level question; term and section questions are added after them.
 */
export function findCandidates(
  blocks: readonly WorkBlock[],
  tools: TextTools,
): QuestionCandidate[] {
  const rules = rulesOf(tools);
  const sentences = sentencesOf(blocks, tools);
  const conclusionAt = blocks.findIndex(
    (b) => b.kind === "heading" && rules.conclusionHeading.test(tools.fold(b.text)),
  );
  const body = sentences.filter(
    (s) => !s.heading && (conclusionAt === -1 || s.block < conclusionAt),
  );
  const conclusion =
    conclusionAt === -1 ? [] : sentences.filter((s) => !s.heading && s.block > conclusionAt);

  const out: QuestionCandidate[] = [];
  for (const s of sentences) {
    const kind = sentenceKind(s, rules);
    if (kind !== null) out.push(candidate(kind, { quote: quoteOf(s.text) }, anchorOf(s)));
  }
  const taken = new Set(out.map((c) => `${c.anchor.block}:${c.anchor.start}`));
  const free = (c: QuestionCandidate) => !taken.has(`${c.anchor.block}:${c.anchor.start}`);
  out.push(...undefinedTerms(body, tools, rules).filter(free));
  out.push(...newInConclusion(body, conclusion, tools, rules).filter(free));
  out.push(...thinSections(blocks, tools));
  return out.sort((a, b) => a.anchor.block - b.anchor.block || a.anchor.start - b.anchor.start);
}
