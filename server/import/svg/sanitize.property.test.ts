import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";

import { sanitizeSvg } from "./sanitize.ts";

// SLIKA-SVG-SRV: whatever mix of drawing and hostile parts an SVG carries, the
// written file has nothing that runs, fetches or links outside it, and writing
// it again changes nothing. Every part below is invented.
const PARTS = [
  '<circle r="1"/>',
  '<rect width="2" height="3" style="fill:red;stroke:url(#g)"/>',
  '<linearGradient id="g"><stop offset="0" stop-color="#000"/></linearGradient>',
  '<path id="p" d="M0 0L1 1"/>',
  '<use href="#p"/>',
  '<use xlink:href="#q"/>',
  '<g id="q"><use href="#p"/></g>',
  "<text>A &amp; B</text>",
  "<script>alert(1)</script>",
  '<g onclick="alert(1)"><circle r="2"/></g>',
  '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>',
  '<image href="https://evil.invalid/x.png"/>',
  '<a xlink:href="javascript:alert(1)"><circle r="3"/></a>',
  "<style>@import url(https://evil.invalid/x.css);</style>",
  '<rect fill="url(https://evil.invalid/p#g)" style="fill:u\\72l(//evil.invalid)"/>',
  '<animate attributeName="href" to="javascript:alert(1)"/>',
  '<use href="data:image/svg+xml;base64,AAAA#a"/>',
  `<rect mask="image-set('https://evil.invalid/x.png' 1x)" style="mask:src('//evil.invalid/y')"/>`,
  "<!-- comment -->",
  '<m:x xmlns:m="https://other.invalid/ns">author</m:x>',
  "<g>",
  "</g>",
];

test.prop([fc.array(fc.constantFrom(...PARTS), { maxLength: 40 })], { numRuns: 300 })(
  "the written SVG is inert and a fixed point",
  (parts) => {
    const input = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">' +
        parts.join("") +
        "</svg>",
    );
    const first = sanitizeSvg(input);
    // Unbalanced <g> make malformed XML, which is refused as a whole.
    if (first === undefined) return;
    const text = first.bytes.toString("utf8").replace('xmlns="http://www.w3.org/2000/svg"', "");
    expect(text).not.toMatch(/<script|foreignObject|<image|<style|<animate|<a[\s>]|<m:/iu);
    expect(text).not.toMatch(/\son[a-z]+=|javascript|data:|https?:|\/\/evil|url\((?!#)|\\/iu);
    expect(text).not.toMatch(/image-set|src\(|evil\.invalid/iu);
    const again = sanitizeSvg(first.bytes);
    expect(again?.bytes.equals(first.bytes)).toBe(true);
    expect(again?.removedParts).toBe(0);
  },
);
