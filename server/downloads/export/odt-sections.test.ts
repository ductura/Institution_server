// ED-POB-123-SRV (docs/contracts/document-schema-v5.md §2.22): the sections of the student in ODT.
// Every value is invented.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { A4_PAGE, renderWorkOdt } from "./index.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const text = (value: string) => ({ type: "text", text: value });
const field = (type: string) => ({ type });
const heading = (n: number, title: string, section?: object) => ({
  type: "heading",
  id: uuid(n),
  level: 1,
  children: [{ ...text(title), marks: [] }],
  ...(section && { section }),
});
const paragraph = (n: number, value: string) => ({
  type: "paragraph",
  id: uuid(n),
  children: [{ ...text(value), marks: [] }],
});
const wide = (n: number) => ({
  type: "table",
  id: uuid(n),
  rows: [
    ["Grad", "Udio"],
    ["Osijek", "12"],
  ],
  header: true,
  stripes: true,
  landscape: true,
});

function bytesOf(...nodes: object[]): Uint8Array {
  const result = renderWorkOdt({
    body: JSON.stringify({ schemaVersion: 5, sources: [], nodes }),
    revision: 7,
    savedAt: "2027-01-01T10:00:00.000Z",
    citations: { kind: "styled", style: "fpzg" },
    labels: merlinHr.exportLabels,
    pageSetup: A4_PAGE,
  });
  if (result.status !== "rendered") throw new Error(result.reason);
  return result.bytes;
}
function odtOf(...nodes: object[]) {
  const files = unzipStored(bytesOf(...nodes));
  const read = (name: string) => Buffer.from(files.get(name)!).toString("utf8");
  const styles = read("styles.xml");
  const content = read("content.xml");
  const master = (name: string) =>
    new RegExp(
      `<style:master-page style:name="${name}"[^>]*?(?:/>|>.*?</style:master-page>)`,
      "u",
    ).exec(styles)?.[0] ?? "";
  return {
    styles,
    master,
    /** The page styles in the order the text starts them. */
    started: [
      ...content.matchAll(
        /<text:(?:h|p) text:style-name="(P\d+)"|<table:table [^>]*table:style-name="(Tbl\d+)"/gu,
      ),
    ]
      .map(
        ([, p, t]) =>
          new RegExp(`style:name="${p ?? t}"[^>]*style:master-page-name="(\\w+)"`, "u").exec(
            content,
          )?.[1],
      )
      .filter(Boolean),
    numbers: [...content.matchAll(/style:page-number="(\d+)"/gu)].map((m) => m[1]),
    layout: (name: string) => {
      const id = /style:page-layout-name="(\w+)"/u.exec(master(name))![1]!;
      return new RegExp(`<style:page-layout style:name="${id}">.*?</style:page-layout>`, "u").exec(
        styles,
      )![0];
    },
    /** What a page style prints in its header, footer or their even pages; null without one. */
    printed: (name: string, element: string) => {
      const line = new RegExp(`<style:${element}>(.*?)</style:${element}>`, "u").exec(master(name));
      const parts = line?.[1]?.matchAll(
        /<text:(chapter|page-number|page-count)[^>]*\/>|<text:tab\/>|(?<=>)([^<>]+)/gu,
      );
      return parts
        ? [...parts].map(([, field, text]) => (field ? `{${field}}` : (text ?? "|"))).join("")
        : null;
    },
  };
}

const RUNNING = {
  headers: { default: { left: [field("chapter")], right: [text("Radni naslov")] } },
  footers: {
    default: { center: [text("Str. "), field("pageNumber"), text("/"), field("pageCount")] },
  },
};

describe("sections of the student in ODT", () => {
  it("keeps the bytes of a work without sections", () => {
    const bytes = bytesOf(
      heading(1, "Uvod"),
      paragraph(2, "Prvi."),
      wide(3),
      paragraph(4, "Drugi."),
    );
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      "ec172328472266feee79fc28b4f4d63717a71ff20499f61b87e316e29543d7e5",
    );
  });

  it("starts a page style with the header and the footer of the section", () => {
    const odt = odtOf(heading(1, "Zahvala"), heading(2, "Uvod", RUNNING), paragraph(3, "Tekst."));
    expect(odt.started).toEqual(["Section1"]);
    expect(odt.printed("Section1", "header")).toBe("{chapter}|Radni naslov");
    expect(odt.printed("Section1", "footer")).toBe("Str. {page-number}/{page-count}");
    expect(odt.layout("Section1")).toContain("<style:header-style>");
    expect(odt.printed("Standard", "header")).toBeNull();
  });

  it("gives the first and the even pages their own line", () => {
    const headers = {
      default: { left: [text("Neparna")] },
      first: {},
      even: { right: [text("Parna")] },
    };
    const odt = odtOf(heading(1, "Uvod", { headers }), paragraph(2, "Tekst."));
    expect(odt.started).toEqual(["Section1First"]);
    expect(odt.master("Section1First")).toContain('style:next-style-name="Section1"');
    expect(odt.printed("Section1First", "header")).toBe("");
    expect(odt.printed("Section1", "header")).toBe("Neparna");
    expect(odt.printed("Section1", "header-left")).toBe("Parna");
  });

  it("goes on with the keys of the section before and sets only its own", () => {
    const odt = odtOf(
      heading(1, "Uvod", { ...RUNNING, pageNumbering: { format: "lowerRoman", start: 3 } }),
      heading(2, "Metode", { pageNumbering: { format: "decimal", start: 1 } }),
      heading(3, "Rasprava", { headers: { default: {} } }),
    );
    expect(odt.started).toEqual(["Section1", "Section2", "Section3"]);
    expect(odt.numbers).toEqual(["3", "1"]);
    expect(odt.layout("Section1")).toContain('style:num-format="i"');
    expect(odt.layout("Section3")).toContain('style:num-format="1"');
    expect(odt.printed("Section2", "header")).toBe("{chapter}|Radni naslov");
    expect(odt.printed("Section3", "header")).toBe("");
    expect(odt.printed("Section3", "footer")).toBe("Str. {page-number}/{page-count}");
  });

  it("turns the page for a wide table and comes back without a first page", () => {
    const section = { ...RUNNING, headers: { ...RUNNING.headers, first: {} } };
    const odt = odtOf(heading(1, "Uvod", section), wide(2), paragraph(3, "Dalje."));
    expect(odt.started).toEqual(["Section1First", "Section1Landscape", "Section1"]);
    expect(odt.layout("Section1Landscape")).toContain('style:print-orientation="landscape"');
    expect(odt.printed("Section1Landscape", "header")).toBe("{chapter}|Radni naslov");
  });

  it("does not turn the page twice in a landscape section", () => {
    const odt = odtOf(
      heading(1, "Prilog", { orientation: "landscape" }),
      wide(2),
      paragraph(3, "x"),
    );
    expect(odt.started).toEqual(["Section1Landscape"]);
  });

  it("adds the gutter at the left, and at the top of a turned page", () => {
    const margin = (layout: string, side: string) =>
      Number(new RegExp(`fo:margin-${side}="([\\d.]+)in"`, "u").exec(layout)![1]);
    const plain = odtOf(heading(1, "Uvod", { gutter: 0 }), wide(2));
    const bound = odtOf(heading(1, "Uvod", { gutter: 720 }), wide(2));
    const added = (name: string, side: string) =>
      margin(bound.layout(name), side) - margin(plain.layout(name), side);
    expect(added("Section1", "left")).toBeCloseTo(0.5, 3);
    expect(added("Section1Landscape", "top")).toBeCloseTo(0.5, 3);
    expect(added("Section1Landscape", "left")).toBe(0);
  });

  it("escapes the text of the student", () => {
    const headers = { default: { left: [text('<a & "b">')] } };
    const odt = odtOf(heading(1, "Uvod", { headers }));
    expect(odt.master("Section1")).toContain("&lt;a &amp; ");
    expect(odt.master("Section1")).not.toContain("<a");
  });
});
