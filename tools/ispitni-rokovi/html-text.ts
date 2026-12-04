const BLOCK =
  /<\/?(?:p|div|br|hr|li|ul|ol|dl|dt|dd|tr|td|th|thead|tbody|tfoot|caption|table|h[1-6]|section|article|header|footer|main|nav|aside|blockquote|pre|figure|figcaption|address|form|fieldset)\b[^>]*>/gi;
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
  // Line breaks in the HTML source are blanks like any other; only block tags break lines,
  // so a paragraph wrapped in the source is still one line of text.
  const withBreaks = withoutCode
    .replace(/\s+/g, " ")
    .replace(BLOCK, "\n")
    // Only a real tag is removed: `<` before a blank or a digit is text a browser shows.
    .replace(/<(?:[A-Za-z][^>]*|\/[A-Za-z][^>]*|![^>]*|\?[^>]*)>/g, "");
  return decodeEntities(withBreaks);
}

const DIV = /<div\b[^>]*>|<\/div\s*>/gi;
const CLASS = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/**
 * HTML of the one `<div>` with the class `classToken`, whose text starts with the line
 * `heading`: the content element of a page. What lies outside it is the site's header,
 * menus and footer. An element that is never closed runs to the end of the page. Null
 * when no such element exists, or when the page has another element of that class (the
 * page changed shape, or carries a second section).
 */
export function contentElement(html: string, classToken: string, heading: string): string | null {
  const source = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const tags = [...source.matchAll(DIV)];
  const found: string[] = [];
  let withClass = 0;
  tags.forEach((tag, index) => {
    if (tag[0].startsWith("</")) return;
    const cls = CLASS.exec(tag[0]);
    const tokens = (cls?.[1] ?? cls?.[2] ?? cls?.[3] ?? "").split(/\s+/);
    if (!tokens.includes(classToken)) return;
    withClass += 1;
    let depth = 0;
    let end = source.length;
    for (const next of tags.slice(index)) {
      depth += next[0].startsWith("</") ? -1 : 1;
      if (depth === 0) {
        end = next.index;
        break;
      }
    }
    const inner = source.slice(tag.index + tag[0].length, end);
    const first = htmlToText(inner)
      .split("\n")
      .map((line) => line.replace(/\s+/g, " ").trim())
      .find((line) => line !== "");
    if (first === heading) found.push(inner);
  });
  // A second element of the same class is a second section the rules would not read.
  return found.length === 1 && withClass === 1 ? (found[0] ?? null) : null;
}
