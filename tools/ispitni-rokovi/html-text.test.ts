import { describe, expect, it } from "vitest";

import { htmlToText } from "./html-text.ts";

describe("htmlToText", () => {
  it("turns block tags into lines, drops scripts and decodes entities", () => {
    const text = htmlToText(
      "<p>Zimski&nbsp;rok<br/>od 1<b>.</b> do 5.</p><script>var a='<p>x</p>'</script><!-- skriveno --><li>odslu&scaron;ano &#269; &#x107; &amp;</li>",
    );
    expect(text.split("\n").filter((l) => l.trim() !== "")).toEqual([
      "Zimski rok",
      "od 1. do 5.",
      "odslušano č ć &",
    ]);
  });
  it("leaves an unknown entity and an invalid code point as they are", () => {
    expect(htmlToText("&nepoznato; &#99999999;")).toBe("&nepoznato; &#99999999;");
  });
});
