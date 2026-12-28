// The namespace scopes of the XML reader: each element adds only its own declarations. Counted, not timed.
import { describe, expect, it } from "vitest";

import { readXml, walk, type XmlElement } from "./xml.ts";

const xml = (text: string): XmlElement => {
  const read = readXml(new TextEncoder().encode(text), { maxDepth: 128, maxAttributes: 2000 });
  if (!read.ok) throw new Error(read.code);
  return read.root;
};

describe("namespace scopes", () => {
  /** The declarations and names written while a part is read. */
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

  // 150 declarations, and each of the 101 names once.
  it("holds each declaration once, however many elements add their own", () => {
    const outer = Array.from({ length: 100 }, (_, i) => ` xmlns:p${i}="urn:x:${i}"`).join("");
    expect(written(`<r${outer}>${'<e xmlns:q="urn:x:q"/>'.repeat(50)}</r>`)).toBe(251);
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

  it("closes an element by any prefix of its namespace, and by no other", () => {
    const closed = (end: string) =>
      readXml(
        new TextEncoder().encode(
          `<r xmlns:a="urn:n" xmlns:b="urn:n" xmlns:c="urn:m"><a:e></${end}:e></r>`,
        ),
        { maxDepth: 128, maxAttributes: 2000 },
      );
    expect(closed("a")).toEqual(closed("b"));
    expect(closed("b").ok).toBe(true);
    expect(closed("c")).toEqual({ ok: false, code: "XML_INVALID" });
  });
});

describe("walk", () => {
  it("gives each element, then its children from the last to the first", () => {
    const root = xml("<r><a><b/>text<c/></a><d><e/></d></r>");
    expect([...walk(root)].map((element) => element.local).join("")).toBe("rdeacb");
  });

  it("gives every child of an element with very many", () => {
    let count = 0;
    for (const element of walk(xml(`<r>${"<e/>".repeat(300_000)}</r>`))) {
      if (element.local === "e") count += 1;
    }
    expect(count).toBe(300_000);
  });
});
