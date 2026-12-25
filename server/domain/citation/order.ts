// The order of the list of sources: the Croatian alphabet, written out (as in text/compare-hr.ts),
// so a submitted work keeps the order it was printed in whatever the ICU data of the server or of
// the browser is (DAN-1684). It is the order Intl.Collator("hr", { sensitivity: "base" }) gave when
// this was written (ICU 78, CLDR 48): the case and the accents do not count, č, ć, dž, đ, lj, nj, š
// and ž are letters of their own, and spaces and punctuation come before digits and letters.
// The same file stands in Institution_front_web_chrome (src/domain/citation); a change here changes
// the printing of submitted works.
//
// The table is order.json: `places` in order, each with the characters that share it; `writtenAs`
// for the characters that sort as others.
import order from "./order.json" with { type: "json" };

const PLACES: readonly string[] = order.places;
const WRITTEN_AS = new Map(Object.entries(order.writtenAs));
const RANK = new Map(PLACES.flatMap((place, rank) => [...place].map((ch) => [ch, rank] as const)));

/** They come right after d, l and n; "d" with a capital "Ž" is not one letter. */
const DIGRAPHS = new Map(order.digraphs.map((two) => [two, RANK.get(two.charAt(0))! + 0.5]));

const NOT_COUNTED = /[\p{M}\p{Cf}\p{Cc}]/gu;

function rankOf(ch: string): number {
  const base = ch.normalize("NFD").replace(NOT_COUNTED, "");
  // A sign that is not above comes last, by its code point.
  return RANK.get(ch) ?? RANK.get(base) ?? PLACES.length + (base || ch).codePointAt(0)!;
}

function ranksOf(text: string): number[] {
  const letters = Array.from(
    text.normalize("NFC").replace(/\s/gu, " "),
    (ch) => WRITTEN_AS.get(ch) ?? ch,
  ).join("");
  const counted = [...letters].filter((ch) => RANK.has(ch) || ch.replace(NOT_COUNTED, "") !== "");
  const out: number[] = [];
  for (let i = 0; i < counted.length; i += 1) {
    const digraph = DIGRAPHS.get(`${counted[i]}${counted[i + 1] ?? ""}`);
    out.push(digraph ?? rankOf(counted[i]!));
    if (digraph !== undefined) i += 1;
  }
  return out;
}

/** Negative when `a` comes before `b` in a list, positive when after, 0 when they are one place. */
export function compareInList(a: string, b: string): number {
  const [x, y] = [ranksOf(a), ranksOf(b)];
  for (let i = 0; i < Math.min(x.length, y.length); i += 1) {
    if (x[i] !== y[i]) return x[i]! - y[i]!;
  }
  return x.length - y.length;
}
