const BLOCK = /<\/?(?:p|div|br|li|ul|ol|tr|td|th|table|h[1-6]|section|article)\b[^>]*>/gi;
const NAMED = new Map([
  ["nbsp", " "],
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["ndash", "–"],
  ["mdash", "—"],
  ["scaron", "š"],
  ["Scaron", "Š"],
  ["ccaron", "č"],
  ["Ccaron", "Č"],
  ["cacute", "ć"],
  ["Cacute", "Ć"],
  ["zcaron", "ž"],
  ["Zcaron", "Ž"],
  ["dstrok", "đ"],
  ["Dstrok", "Đ"],
]);

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      return safeCodePoint(Number.parseInt(body.slice(2), 16)) ?? whole;
    }
    if (body.startsWith("#")) return safeCodePoint(Number(body.slice(1))) ?? whole;
    return NAMED.get(body) ?? whole;
  });
}

function safeCodePoint(code: number): string | null {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : null;
}

/** Visible text of an HTML page, block tags as line breaks, scripts and styles dropped. */
export function htmlToText(html: string): string {
  const withoutCode = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const withBreaks = withoutCode.replace(BLOCK, "\n").replace(/<[^>]*>/g, "");
  return decodeEntities(withBreaks);
}
