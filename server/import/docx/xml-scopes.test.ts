// The namespace scopes of the XML reader: each element adds only its own declarations. Counted, not timed.
import { describe, expect, it } from "vitest";

import { readXml, type XmlElement } from "./xml.ts";

const xml = (text: string): XmlElement => {
  const read = readXml(new TextEncoder().encode(text), { maxDepth: 128, maxAttributes: 2000 });
  if (!read.ok) throw new Error(read.code);
  return read.root;
};

describe("namespace scopes", () => {
  /** The declarations written while a part is read. */
  function written(text: string): number {
    const set = Map.prototype.set;
    let count = 0;
    Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (typeof value === "string" && value.startsWith("urn:x:")) count += 1;
      return set.call(this, key, value);
    };
    try {
      xml(text);
    } finally {
      Map.prototype.set = set;
    }
    return count;
  }

  it("holds each declaration once, however many elements add their own", () => {
    const outer = Array.from({ length: 100 }, (_, i) => ` xmlns:p${i}="urn:x:${i}"`).join("");
    expect(written(`<r${outer}>${'<e xmlns:q="urn:x:q"/>'.repeat(50)}</r>`)).toBe(150);
  });

  it("takes the nearest declaration and gives the outer one back after it", () => {
    const root = xml(
      '<r xmlns="urn:a" xmlns:p="urn:p"><a xmlns:p="urn:q"><p:b xmlns=""><c/></p:b></a><p:d/></r>',
    );
    const seen: string[] = [];
    const visit = (element: XmlElement) => {
      seen.push(`${element.local} ${element.ns}`);
      for (const child of element.children) if (typeof child !== "string") visit(child);
    };
    visit(root);
    expect(seen).toEqual(["r urn:a", "a urn:a", "b urn:q", "c ", "d urn:p"]);
  });
});
