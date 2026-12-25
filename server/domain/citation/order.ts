// The order of the list of sources: the Croatian alphabet, written out (as in text/compare-hr.ts),
// so a submitted work keeps the order it was printed in whatever the ICU data of the server or of
// the browser is (DAN-1684). It is the order Intl.Collator("hr", { sensitivity: "base" }) gave when
// this was written (ICU 78, CLDR 48): the case and the accents do not count, č, ć, dž, đ, lj, nj, š
// and ž are letters of their own, and spaces and punctuation come before digits and letters.
// The same file stands in Institution_front_web_chrome (src/domain/citation); a change here changes
// the printing of submitted works.
//
// The table is order.json: `places` in order, parted by spaces, each with the characters that share
// it; `writtenAs` for the characters that sort as several others; `ignored` for those that do not
// count. It holds every character of the Basic Multilingual Plane that is Latin, Greek, Cyrillic or
// common to all scripts, and the digits of every other script there.
import order from "./order.json" with { type: "json" };

const PLACES = [" ", ...order.places.flatMap((line) => line.split(" "))];
const WRITTEN_AS = new Map(Object.entries(order.writtenAs));
const RANK = new Map(PLACES.flatMap((place, rank) => [...place].map((ch) => [ch, rank] as const)));

/** They come right after d, l and n; "d" with a capital "Ž" is not one letter. */
const DIGRAPHS = new Map(order.digraphs.map((two) => [two, RANK.get(two.charAt(0))! + 0.5]));

const IGNORED = new Set(order.ignored);
const NOT_COUNTED = /[\p{M}\p{Cf}\p{Cc}]/gu;

const bare = (text: string) => text.replace(NOT_COUNTED, "");
const written = (ch: string) => WRITTEN_AS.get(ch) ?? (RANK.has(ch) ? ch : undefined);

/** The characters `ch` sorts as: itself, its letters without marks ("₂" is "2"), or none. */
function lettersOf(ch: string): string {
  if (IGNORED.has(ch)) return "";
  return (
    written(ch) ??
    written(bare(ch.normalize("NFD"))) ??
    Array.from(bare(ch.normalize("NFKD")), (part) => written(part) ?? part).join("")
  );
}

/** A letter of another script comes last and an emoji before the digits, both by code point. */
function rankOf(ch: string): number {
  const code = ch.codePointAt(0)!;
  const emoji = code >= 0x1f000 && code <= 0x1fbff;
  return RANK.get(ch) ?? (emoji ? RANK.get("0")! - 1 + code / 0x200000 : PLACES.length + code);
}

function ranksOf(text: string): number[] {
  const spaced = text.normalize("NFC").replace(/[^\S\ufeff]/gu, " ");
  const counted = [...Array.from(spaced, lettersOf).join("")];
  const out: number[] = [];
  for (let i = 0; i < counted.length; i += 1) {
    const digraph = DIGRAPHS.get(`${counted[i]}${counted[i + 1] ?? ""}`);
    out.push(digraph ?? rankOf(counted[i]!));
    if (digraph !== undefined) i += 1;
  }
  return out;
}

function compareRanks(x: readonly number[], y: readonly number[]): number {
  for (let i = 0; i < Math.min(x.length, y.length); i += 1) {
    if (x[i] !== y[i]) return x[i]! - y[i]!;
  }
  return x.length - y.length;
}

/** Negative when `a` comes before `b` in a list, positive when after, 0 when they are one place. */
export const compareInList = (a: string, b: string): number => compareRanks(ranksOf(a), ranksOf(b));

/** compareInList for one sorting: each text is taken apart once, and forgotten with the sorting. */
export function listComparer(): typeof compareInList {
  const known = new Map<string, number[]>();
  const of = (text: string) => {
    const ranks = known.get(text) ?? ranksOf(text);
    known.set(text, ranks);
    return ranks;
  };
  return (a, b) => compareRanks(of(a), of(b));
}
