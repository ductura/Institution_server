import { describe, expect, it } from "vitest";

import { sanitizeSvg, SVG_MAX_BYTES, SVG_MAX_ELEMENTS, SVG_MAX_USES } from "./sanitize.ts";

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const XLINK = 'xmlns:xlink="http://www.w3.org/1999/xlink"';
const bytes = (text: string) => Buffer.from(text, "utf8");
const svg = (inner: string, attributes = 'viewBox="0 0 100 50"') =>
  bytes(`<svg ${NS} ${XLINK} ${attributes}>${inner}</svg>`);
const clean = (input: Uint8Array) => {
  const result = sanitizeSvg(input);
  if (result === undefined) throw new Error("refused");
  return { ...result, text: result.bytes.toString("utf8") };
};

/** Nothing that runs, fetches or links outside the file may remain. */
function expectInert(output: string) {
  const text = output.replace(` ${NS}`, "");
  expect(text).not.toMatch(/<script|foreignObject|<image|<iframe|<style|<animate|<set\b/iu);
  expect(text).not.toMatch(/\son[a-z]+=/iu);
  expect(text).not.toMatch(/javascript|vbscript|data:|https?:|file:|\/\/evil/iu);
  expect(text).not.toMatch(/url\((?!#)/iu);
  expect(text).not.toMatch(/<!DOCTYPE|<!ENTITY|<\?|<!--/iu);
  expect(text).not.toMatch(/xlink:href/iu);
}

describe("a drawing without descriptions", () => {
  const plain = (input: Uint8Array) =>
    sanitizeSvg(input, { descriptions: false })?.bytes.toString("utf8");

  it("leaves out title and desc at any depth and keeps the drawn text", () => {
    const input = svg(
      "<title>Izmisljen autor</title><desc>Izmisljen opis</desc>" +
        "<g><title>Izmisljen autor</title><text>Nacrtano<desc>Izmisljen opis</desc></text></g>",
    );
    const expected = `<svg ${NS} viewBox="0 0 100 50"><g><text>Nacrtano</text></g></svg>`;
    expect(clean(input).text).toContain("Izmisljen autor");
    expect(plain(input)).toBe(expected);
    expect(plain(bytes(expected))).toBe(expected);
  });

  it("gives the same bytes when there is no description", () => {
    const input = svg('<rect width="1" height="1"/>');
    expect(plain(input)).toBe(clean(input).text);
  });
});

describe("an ordinary drawing", () => {
  it("keeps shapes, text, gradients and local references and reads the natural size", () => {
    const input = svg(
      '<defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient>' +
        '<path id="p" d="M0 0L10 10"/></defs>' +
        '<g transform="translate(1,2)"><rect width="10" height="5" fill="url(#g)" style="stroke:#000;stroke-width:2"/>' +
        '<use xlink:href="#p" x="5"/><text x="1" y="2">A &amp; B &lt; C</text></g>',
    );
    const result = clean(input);
    expect(result.removedParts).toBe(0);
    expect(result.pixelWidth).toBe(100);
    expect(result.pixelHeight).toBe(50);
    expect(result.text).toBe(
      `<svg ${NS} viewBox="0 0 100 50"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient>` +
        '<path id="p" d="M0 0L10 10"/></defs><g transform="translate(1,2)">' +
        '<rect width="10" height="5" fill="url(#g)" style="stroke:#000;stroke-width:2"/>' +
        '<use href="#p" x="5"/><text x="1" y="2">A &amp; B &lt; C</text></g></svg>',
    );
  });

  it("takes width and height in px before the viewBox and rounds up", () => {
    expect(clean(svg("", 'width="10.2px" height="3" viewBox="0 0 1 1"'))).toMatchObject({
      pixelWidth: 11,
      pixelHeight: 3,
    });
    expect(clean(svg("", 'width="50%" height="3em"'))).toMatchObject({
      pixelWidth: null,
      pixelHeight: null,
    });
    expect(clean(svg("", 'viewBox="0 0 30000 10"'))).toMatchObject({ pixelWidth: null });
  });

  it("drops the public DOCTYPE editors write and a byte order mark", () => {
    const input = bytes(
      '\ufeff<?xml version="1.0" encoding="UTF-8"?>\n<!-- editor -->\n' +
        '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">' +
        `<svg ${NS}><circle r="1"/></svg>`,
    );
    const result = clean(input);
    expect(result.text).toBe(`<svg ${NS}><circle r="1"/></svg>`);
    expect(result.removedParts).toBe(1);
  });

  it("is a fixed point: sanitizing the output again changes nothing", () => {
    const first = clean(
      svg(
        '<script>alert(1)</script><g onclick="x()"><text>\t a\r\nb "c" </text>' +
          '<rect style="fill:red;behavior:url(x.htc)" title="&#9;x&quot;"/></g>',
      ),
    );
    const second = clean(first.bytes);
    expect(second.text).toBe(first.text);
    expect(second.removedParts).toBe(0);
  });
});

describe("hostile SVG", () => {
  const cases: [string, string][] = [
    ["script element", "<script>alert(document.cookie)</script>"],
    [
      "script in another prefix",
      '<s:script xmlns:s="http://www.w3.org/2000/svg">alert(1)</s:script>',
    ],
    ["script with CDATA", "<script><![CDATA[alert(1)]]></script>"],
    ["event attribute", '<rect onload="alert(1)" onmouseover="alert(2)" width="1" height="1"/>'],
    ["event on the root child g", '<g onclick="alert(1)"><circle r="1"/></g>'],
    [
      "foreignObject with HTML",
      '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><iframe src="javascript:alert(1)"/></div></foreignObject>',
    ],
    ["javascript link", '<a xlink:href="javascript:alert(1)"><circle r="1"/></a>'],
    ["javascript link with SVG 2 href", '<a href="javascript:alert(1)"><text>x</text></a>'],
    ["encoded javascript href", '<use href="&#106;avascript:alert(1)"/>'],
    ["external use", '<use xlink:href="https://evil.invalid/sprite.svg#a"/>'],
    ["data use", '<use href="data:image/svg+xml;base64,PHN2Zy8+#a"/>'],
    ["external image", '<image href="https://evil.invalid/track.png" width="1" height="1"/>'],
    ["data image", '<image xlink:href="data:image/svg+xml,&lt;svg onload=alert(1)&gt;"/>'],
    ["file image", '<image href="file:///etc/passwd"/>'],
    [
      "style element with import",
      "<style>@import url(https://evil.invalid/x.css); rect{fill:url(https://evil.invalid/a)}</style>",
    ],
    ["external fill", '<rect fill="url(https://evil.invalid/p.svg#g)" width="1" height="1"/>'],
    ["external url in style", '<rect style="fill:url(//evil.invalid/x#g);stroke:red" width="1"/>'],
    ["css escape in style", '<rect style="fill:u\\72l(https://evil.invalid/x)" width="1"/>'],
    ["css comment trick", '<rect style="fill:u/**/rl(https://evil.invalid/x)" width="1"/>'],
    ["css expression", '<rect style="width:expression(alert(1))" fill="red"/>'],
    ["data url in mask", '<rect mask="url(data:image/svg+xml;base64,AAAA)"/>'],
    [
      "animate rewriting a link",
      '<a><animate attributeName="href" to="javascript:alert(1)"/><text>x</text></a>',
    ],
    ["set rewriting a link", '<set attributeName="xlink:href" to="javascript:alert(1)"/>'],
    ["feImage in a filter", '<filter id="f"><feImage href="https://evil.invalid/x.png"/></filter>'],
    [
      "iframe in an HTML namespace",
      '<iframe xmlns="http://www.w3.org/1999/xhtml" src="https://evil.invalid"/>',
    ],
    ["handler and listener", '<handler type="text/javascript">alert(1)</handler>'],
    [
      "unknown namespace attribute",
      '<rect xmlns:ev="http://www.w3.org/2001/xml-events" ev:event="click" width="1"/>',
    ],
    ["xml:base", '<g xml:base="https://evil.invalid/"><use href="#a"/></g>'],
  ];

  it.each(cases)("%s: nothing that runs or fetches is kept", (_name, inner) => {
    const result = sanitizeSvg(svg(inner));
    if (result === undefined) return; // a refusal is as safe as a clean file
    expectInert(result.bytes.toString("utf8"));
    expect(result.removedParts).toBeGreaterThan(0);
  });

  it("drops comments, which the reader never passes on", () => {
    const result = clean(svg('<!-- <script>alert(1)</script> --><circle r="1"/>'));
    expect(result.text).toBe(`<svg ${NS} viewBox="0 0 100 50"><circle r="1"/></svg>`);
  });

  it("keeps the drawing inside a dropped link", () => {
    const result = clean(svg('<a href="https://primjer.invalid"><circle r="1"/></a>'));
    expect(result.text).toBe(`<svg ${NS} viewBox="0 0 100 50"><circle r="1"/></svg>`);
    expect(result.removedParts).toBe(1);
  });

  it("drops editor metadata and other namespaces, which may name the author", () => {
    const result = clean(
      svg(
        '<metadata><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">Ana Izmišljena</rdf:RDF></metadata>' +
          '<i:pgf xmlns:i="http://ns.adobe.com/AdobeIllustrator/10.0/">AAAA</i:pgf>' +
          '<path xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" inkscape:label="Ana" d="M0 0"/>',
      ),
    );
    expect(result.text).toBe(`<svg ${NS} viewBox="0 0 100 50"><path d="M0 0"/></svg>`);
    expect(result.removedParts).toBe(3);
  });

  it.each([
    [
      "internal DTD subset",
      `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaa">]><svg ${NS}>&a;</svg>`,
    ],
    [
      "billion laughs",
      `<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]><svg ${NS}>&lol2;</svg>`,
    ],
    [
      "external entity",
      `<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg ${NS}><text>&xxe;</text></svg>`,
    ],
    ["system DOCTYPE", `<!DOCTYPE svg SYSTEM "https://evil.invalid/x.dtd"><svg ${NS}/>`],
    ["undeclared entity", `<svg ${NS}><text>&nbsp;</text></svg>`],
    ["root that is not svg", `<html xmlns="http://www.w3.org/1999/xhtml"><svg ${NS}/></html>`],
    ["svg without the SVG namespace", "<svg><script>alert(1)</script></svg>"],
    ["HTML disguised as SVG", "<svg/onload=alert(1)>"],
    ["two roots", `<svg ${NS}/><svg ${NS}/>`],
    ["unclosed", `<svg ${NS}><g>`],
    ["UTF-16", ""],
    ["not UTF-8", ""],
    ["encoding other than UTF-8", `<?xml version="1.0" encoding="ISO-8859-1"?><svg ${NS}/>`],
    ["empty", ""],
  ])("refuses %s", (name, text) => {
    const input =
      name === "UTF-16"
        ? Buffer.from(`\ufeff<svg ${NS}/>`, "utf16le")
        : name === "not UTF-8"
          ? Buffer.concat([
              bytes(`<svg ${NS}><text>`),
              Buffer.from([0xc3, 0x28]),
              bytes("</text></svg>"),
            ])
          : bytes(text);
    expect(sanitizeSvg(input)).toBeUndefined();
  });

  it("refuses nesting deeper than 64", () => {
    expect(sanitizeSvg(svg("<g>".repeat(70) + "</g>".repeat(70)))).toBeUndefined();
  });

  it("refuses more than SVG_MAX_ELEMENTS elements, counted before anything is dropped", () => {
    expect(sanitizeSvg(svg("<x/>".repeat(SVG_MAX_ELEMENTS + 1)))).toBeUndefined();
    expect(sanitizeSvg(svg("<circle/>".repeat(SVG_MAX_ELEMENTS)))).toBeDefined();
  });

  it("refuses more than SVG_MAX_BYTES before reading anything", () => {
    const pad = "<circle/>".repeat(Math.ceil(SVG_MAX_BYTES / 9));
    expect(sanitizeSvg(svg(pad))).toBeUndefined();
    const filler = " ".repeat(SVG_MAX_BYTES - svg("").length);
    expect(sanitizeSvg(svg(filler))).toBeDefined();
  });

  it("keeps no use that points to a use, to itself or outside, and at most SVG_MAX_USES", () => {
    const nested = clean(
      svg(
        '<g id="a"><circle r="1"/></g><g id="b"><use href="#a"/><use href="#a"/></g>' +
          '<use href="#b"/><g id="c"><use href="#c"/></g><use id="d" href="#a"/><use href="#d"/><use href="#none"/>',
      ),
    );
    expect(nested.text).toBe(
      `<svg ${NS} viewBox="0 0 100 50"><g id="a"><circle r="1"/></g><g id="b"><use href="#a"/><use href="#a"/></g>` +
        '<g id="c"/><use id="d" href="#a"/></svg>',
    );
    expect(nested.removedParts).toBe(4);
    const many = clean(
      svg('<path id="p" d="M0 0"/>' + '<use href="#p"/>'.repeat(SVG_MAX_USES + 5)),
    );
    expect(many.text.match(/<use /gu)).toHaveLength(SVG_MAX_USES);
    expect(many.removedParts).toBe(5);
  });

  it("keeps one id once: a second element with the same id loses it", () => {
    const result = clean(svg('<path id="p" d="M0 0"/><circle id="p" r="1"/><use href="#p"/>'));
    expect(result.text).toContain('<circle r="1"/>');
    expect(result.removedParts).toBe(1);
  });
});

describe("cost", () => {
  // A prologue, a DOCTYPE or a length padded with spaces once made two repeats of a
  // regex compete for the same spaces (quadratic: about 10 s for 100 000). Every path
  // must stay linear, so a hostile upload cannot hold the event loop.
  const NS_ATTR = NS;
  const pad = " ".repeat(100_000);
  it.each([
    ["spaces before the root", `${pad}<svg ${NS_ATTR}/>`],
    ["spaces before something that is not XML", `${pad}x`],
    ["spaces inside a DOCTYPE", `<!DOCTYPE svg${pad}x><svg ${NS_ATTR}/>`],
    ["spaces after a public id", `<!DOCTYPE svg PUBLIC "a"${pad}x><svg ${NS_ATTR}/>`],
    ["spaces inside a width", `<svg ${NS_ATTR} width="1${pad}x" height="1"/>`],
    ["spaces inside url(", `<svg ${NS_ATTR}><rect fill="url(${pad}x"/></svg>`],
  ])("%s is read in linear time", (_name, text) => {
    const started = performance.now();
    sanitizeSvg(bytes(text));
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("checks many uses of a large group without walking it again for each", () => {
    const input = `<svg ${NS_ATTR}><g id="g">${"<circle/>".repeat(300)}</g>${'<use href="#g"/>'.repeat(5000)}</svg>`;
    const started = performance.now();
    const result = clean(bytes(input));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(result.text.match(/<use /gu)).toHaveLength(SVG_MAX_USES);
  });
});

describe("drawing amplification through references", () => {
  const circles = (n: number) => '<circle r="1"/>'.repeat(n);

  it("refuses a use that reaches a large group through a mask, where no use names a use", () => {
    const input = svg(
      `<g id="big">${circles(2000)}</g><mask id="m"><use href="#big"/></mask>` +
        `<g id="t"><rect width="1" height="1" mask="url(#m)"/></g>` +
        '<use href="#t"/>'.repeat(SVG_MAX_USES),
    );
    expect(sanitizeSvg(input)).toBeUndefined();
  });

  it("refuses masks nested inside one another, which double what is drawn at each step", () => {
    let defs = '<mask id="m0"><rect width="1" height="1"/></mask>';
    for (let i = 1; i <= 30; i++) {
      defs += `<mask id="m${i}"><rect mask="url(#m${i - 1})"/><rect style="mask:url(#m${i - 1})"/></mask>`;
    }
    expect(sanitizeSvg(svg(`<defs>${defs}</defs><rect mask="url(#m30)"/>`))).toBeUndefined();
  });

  it("refuses a marker drawn on every vertex of a long path", () => {
    const d = "M0 0" + " L1 1".repeat(2000);
    const input = svg(
      `<marker id="k">${circles(200)}</marker><path d="${d}" marker-mid="url(#k)"/>`,
    );
    expect(sanitizeSvg(input)).toBeUndefined();
  });

  it.each([
    ["closing the path again and again", "M10 10" + "z".repeat(20_000)],
    ["horizontal lines, one number each", "M0 0" + "h1".repeat(6000)],
    ["vertical lines, one number each", "M0 0" + "v1".repeat(6000)],
  ])("refuses a marker on every vertex made by %s", (_name, d) => {
    const input = svg(
      `<marker id="k">${circles(10)}</marker><path d="${d}" marker-mid="url(#k)"/>`,
    );
    expect(sanitizeSvg(input)).toBeUndefined();
  });

  // sigurnosni-nalazi#128: marker-* is inherited, so a marker written on a g, the
  // root svg or a use lands on every vertex below; it is dropped there.
  describe("an inherited marker", () => {
    const d = "M10 10" + "z".repeat(5000);
    const marker = `<defs><marker id="m">${circles(2000)}</marker></defs>`;
    it.each([
      ["a g", svg(`${marker}<g marker-mid="url(#m)"><path d="${d}"/></g>`)],
      ["a g, in its style", svg(`${marker}<g style="marker-mid:url(#m)"><path d="${d}"/></g>`)],
      ["nested groups", svg(`${marker}<g marker-end="url(#m)"><g><g><path d="${d}"/></g></g></g>`)],
      [
        "the root svg",
        svg(`${marker}<path d="${d}"/>`, 'viewBox="0 0 100 50" marker-mid="url(#m)"'),
      ],
      [
        "the root svg, in its style",
        svg(`${marker}<path d="${d}"/>`, 'viewBox="0 0 100 50" style="marker-start:url(#m)"'),
      ],
      [
        "a use of a path",
        svg(`${marker}<defs><path id="p" d="${d}"/></defs><use href="#p" marker-mid="url(#m)"/>`),
      ],
    ])("is dropped from %s, so no vertex below draws it", (_name, input) => {
      const out = clean(input);
      const text = Buffer.from(out.bytes).toString("utf8");
      expect(text).not.toMatch(/marker-(start|mid|end)/u);
      expect(out.removedParts).toBe(1);
    });

    it("is still counted where it is written on the shape itself", () => {
      expect(sanitizeSvg(svg(`${marker}<path d="${d}" marker-mid="url(#m)"/>`))).toBeUndefined();
      expect(
        sanitizeSvg(svg(`${marker}<path d="${d}" style="marker-mid:url(#m)"/>`)),
      ).toBeUndefined();
    });

    it("keeps a marker on a short shape", () => {
      const input = svg(`${marker}<line x2="10" marker-end="url(#m)"/>`);
      expect(Buffer.from(clean(input).bytes).toString("utf8")).toContain('marker-end="url(#m)"');
    });
  });

  it("keeps the same short paths when they carry no marker", () => {
    for (const d of ["M10 10" + "z".repeat(20_000), "M0 0" + "h1".repeat(6000)]) {
      expect(clean(svg(`<path d="${d}"/>`)).removedParts).toBe(0);
    }
  });

  it("counts the vertices of points as pairs of numbers", () => {
    const points = "0,0 ".repeat(4000);
    const input = svg(
      `<marker id="k">${circles(10)}</marker><polyline points="${points}" marker-mid="url(#k)"/>`,
    );
    expect(clean(input).removedParts).toBe(0);
  });

  it.each([
    [
      "masks",
      '<mask id="a"><rect mask="url(#b)"/></mask><mask id="b"><rect mask="url(#a)"/></mask><rect mask="url(#a)"/>',
    ],
    [
      "gradients",
      '<linearGradient id="a" href="#b"/><linearGradient id="b" href="#a"/><rect fill="url(#a)"/>',
    ],
    ["a clip path naming itself", '<clipPath id="c"><rect clip-path="url(#c)"/></clipPath>'],
  ])("refuses a reference cycle through %s", (_name, inner) => {
    expect(sanitizeSvg(svg(inner))).toBeUndefined();
  });

  it("leaves out pattern, whose tiles a reader repeats by geometry", () => {
    const result = clean(
      svg(
        '<pattern id="p" width="0.001" height="0.001"><circle r="1"/></pattern><rect fill="url(#p)"/>',
      ),
    );
    expect(result.text).not.toContain("<pattern");
    expect(result.removedParts).toBe(1);
  });

  it("keeps ordinary arrowheads, clip paths and gradient chains", () => {
    const result = clean(
      svg(
        '<defs><marker id="arrow" markerWidth="4" markerHeight="4" orient="auto"><path d="M0 0L4 2L0 4z"/></marker>' +
          '<clipPath id="c"><rect width="50" height="50"/></clipPath>' +
          '<linearGradient id="base"><stop offset="0" stop-color="#000"/></linearGradient>' +
          '<linearGradient id="g" href="#base"/></defs>' +
          '<path d="M0 0L10 10L20 0" marker-end="url(#arrow)" stroke="url(#g)"/>' +
          '<g clip-path="url(#c)">' +
          circles(100) +
          "</g>",
      ),
    );
    expect(result.removedParts).toBe(0);
  });
});

describe("functions and strings in values", () => {
  it.each([
    ["image-set in mask", `<rect mask="image-set('https://evil.invalid/x.png' 1x)"/>`],
    [
      "prefixed image-set in style",
      `<rect style="mask:-webkit-image-set('https://evil.invalid/x.png' 1x)"/>`,
    ],
    ["image()", `<rect mask="image('https://evil.invalid/x.png')"/>`],
    ["src()", `<rect mask="src('https://evil.invalid/x.png')"/>`],
    ["cross-fade()", `<rect style="mask:cross-fade('https://evil.invalid/a.png', red 50%)"/>`],
    ["element()", `<rect fill="element(#a)"/>`],
    ["var() and env()", `<rect fill="var(--x)" stroke="env(x)"/>`],
    ["a bare quoted address", `<rect mask="'https://evil.invalid/x.png'"/>`],
    [
      "a function with spaces before (",
      `<rect style="mask:image-set ('//evil.invalid/x.png' 1x)"/>`,
    ],
  ])("drops %s", (_name, inner) => {
    const result = clean(svg(inner));
    expect(result.text).toBe(`<svg ${NS} viewBox="0 0 100 50"><rect/></svg>`);
    expect(result.removedParts).toBeGreaterThan(0);
  });

  it("keeps colours, transforms, a local paint with fallback and quoted font names", () => {
    const inner =
      '<g transform="rotate (45) translate(1 2) scale(2) matrix(1,0,0,1,0,0) skewX(3)">' +
      '<rect fill="rgb(1,2,3)" stroke="hsla(1,50%,50%,0.5)" style="fill:url(#g) red;stroke:rgba(0,0,0,0.5)"/>' +
      `<text font-family="'Times New Roman', serif" style="font-family:&quot;Noto Sans&quot;">a</text></g>`;
    const result = clean(svg(inner));
    expect(result.removedParts).toBe(0);
    expect(result.text).toContain("rotate (45) translate(1 2)");
    expect(result.text).toContain("font-family=\"'Times New Roman', serif\"");
  });

  it("checks a long value with many parentheses in linear time", () => {
    const value = "rgb(1,2,3) ".repeat(40_000);
    const started = performance.now();
    const result = clean(svg(`<rect fill="${value}"/>`));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(result.removedParts).toBe(0);
  });
});
