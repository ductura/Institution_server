// The PDF of a long work: every page keeps its text, other requests go on while it is written,
// also within one block, works are written one at a time, and a work past the page limit says where
// its text is.
import { getDocumentProxy } from "unpdf";
import { afterEach, describe, expect, it, vi } from "vitest";

import { merlinHr } from "../../../../locales/index.ts";
import type { VersionedDocument } from "../../../domain/index.ts";

import { renderWorkFiles, sha256Hex } from "./index.ts";
import { MAX_PAGES } from "./render.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const paragraph = (n: number, text: string) => ({
  type: "paragraph",
  id: uuid(n),
  children: [{ type: "text", text, marks: [] }],
});
const filesOf = (nodes: object[], student = "Demo Anić") =>
  renderWorkFiles({
    document: { schemaVersion: 5, sources: [], nodes } as unknown as VersionedDocument,
    student,
    labels: merlinHr.exportLabels,
    citationStyle: "fpzg",
  });
const textOf = async (pdf: Uint8Array): Promise<string[]> => {
  const file = await getDocumentProxy(Uint8Array.from(pdf));
  const pages: string[] = [];
  for (let n = 1; n <= file.numPages; n += 1) {
    const { items } = await (await file.getPage(n)).getTextContent();
    pages.push(items.map((item) => ("str" in item ? item.str : "")).join(" "));
  }
  return pages;
};
const long = Array.from({ length: 600 }, (_, n) => paragraph(n + 1, `Izmišljeni odlomak ${n}.`));
/** A work of `pages` pages. */
const broken = (pages: number) => [
  paragraph(1, "Izmišljeni početak."),
  ...Array.from({ length: pages - 1 }, (_, n) => ({ type: "pageBreak", id: uuid(n + 2) })),
  paragraph(pages + 1, "Izmišljeni kraj."),
];

const sentences = Array.from({ length: 400 }, (_, n) => `Izmišljena rečenica ${n}.`);
/** One block each, with much text in it. */
const blocks: [string, object][] = [
  ["a paragraph", paragraph(1, sentences.join(" "))],
  [
    "a table",
    {
      type: "table",
      id: uuid(1),
      rows: sentences.map((text) => [text]),
      caption: "Izmišljena tablica",
      header: true,
      stripes: false,
      landscape: false,
    },
  ],
];
afterEach(() => {
  vi.restoreAllMocks();
});

describe("the PDF of a long work", () => {
  it("keeps the text of every page, in order", async () => {
    const pages = await textOf((await filesOf(long)).pdf);
    expect(pages.length).toBeGreaterThan(10);
    expect(pages.every((page) => page.includes("Izmišljeni odlomak"))).toBe(true);
    const numbers = [...pages.join(" ").matchAll(/odlomak (\d+)\./gu)].map(([, n]) => Number(n));
    expect(numbers).toEqual(long.map((_, n) => n));
  });

  it("lets other requests go on while it is written", async () => {
    let done = false;
    let turns = 0;
    const other = () => {
      turns += 1;
      if (!done) setImmediate(other);
    };
    setImmediate(other);
    await filesOf(Array.from({ length: 6 }, () => long).flat());
    done = true;
    expect(turns).toBeGreaterThan(5);
  });

  it.each(blocks)("lets other requests go on within one block: %s", async (_name, block) => {
    // Every look at the clock finds that the turn is over, so the speed of the machine is no part
    // of the test.
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 1000));
    const turns = vi.spyOn(globalThis, "setImmediate");
    const { pdf } = await filesOf([block]);
    // At least one for every sentence; saving the file waits in its own way.
    expect(turns.mock.calls.length).toBeGreaterThan(sentences.length);
    vi.restoreAllMocks();
    const alone = await filesOf([block]);
    expect(sha256Hex(pdf)).toBe(sha256Hex(alone.pdf));
  });

  it("keeps every character of a word longer than one step of the drawing", async () => {
    const word = Array.from({ length: 900 }, (_, n) => `${n}-`).join("");
    const pages = await textOf((await filesOf([paragraph(1, word)])).pdf);
    expect(pages.join("").replace(/\s+/gu, "")).toContain(word);
  });

  it("writes one work at a time and goes on after one that failed", async () => {
    const order: string[] = [];
    const first = filesOf(long, "Prvi").then(() => order.push("first"));
    const broke = filesOf([{ type: "paragraph", id: uuid(1) }]).catch(() => order.push("failed"));
    const last = filesOf([paragraph(1, "Kratko.")], "Treći").then((files) => {
      order.push("last");
      return files;
    });
    await Promise.all([first, broke, last]);
    expect(order).toEqual(["first", "failed", "last"]);
    const alone = await filesOf([paragraph(1, "Kratko.")], "Treći");
    expect(sha256Hex((await last).pdf)).toBe(sha256Hex(alone.pdf));
  });

  it("prints a work of the most pages whole", async () => {
    const { pdf } = await filesOf(broken(MAX_PAGES));
    const file = await getDocumentProxy(Uint8Array.from(pdf));
    expect(file.numPages).toBe(MAX_PAGES);
  });

  it("says in the PDF of a longer work that the whole work is in the Word file", async () => {
    const { pdf, docx } = await filesOf(broken(MAX_PAGES + 1));
    const pages = await textOf(pdf);
    expect(pages).toHaveLength(1);
    const shown = pages[0]!.replace(/\s+/gu, " ");
    expect(shown).toContain("Demo Anić");
    expect(shown).toContain(merlinHr.exportLabels.tooLong);
    expect(shown).not.toContain("Izmišljeni početak.");
    const word = Buffer.from(docx).toString("utf8");
    expect(word).toContain("Izmišljeni početak.");
    expect(word).toContain("Izmišljeni kraj.");
  });
});
