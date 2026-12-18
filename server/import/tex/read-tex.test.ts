// UVOZ-TEX-MD-SRV: the LaTeX reader. Invented text only.
import { describe, expect, it } from "vitest";

import { IMPORT_READ_LIMITS } from "../../contracts/index.ts";
import {
  validateDocumentV4,
  type DocumentNodeV4,
  type DocumentSource,
} from "../../domain/index.ts";
import { counterUuid, enc, SOURCE_KEY } from "../../../test-support/text-import/index.ts";

import { readTex } from "./read-tex.ts";

const limits = IMPORT_READ_LIMITS;
function read(text: string, sources?: ReadonlyMap<string, DocumentSource>) {
  const result = readTex(enc(text), limits, {
    uuid: counterUuid(),
    ...(sources ? { sources } : {}),
  });
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  expect(validateDocumentV4(result.content).ok).toBe(true);
  return result;
}
const types = (nodes: DocumentNodeV4[]) => nodes.map((node) => node.type);

describe("readTex", () => {
  it("reads sections, marks, escapes and typographic dashes", () => {
    const result = read(
      String.raw`\documentclass{article}
\begin{document}
\section{Uvod}
Tekst \textbf{podebljan} i \emph{kurziv}, 50\% -- \textquoteleft navod\textquoteright.

\subsection{Dio}
Drugi \href{https://primjer.invalid/a}{odlomak}.
\end{document}`,
    );
    expect(types(result.content.nodes)).toEqual(["heading", "paragraph", "heading", "paragraph"]);
    expect(result.content.nodes[2]).toMatchObject({ type: "heading", level: 2 });
    const text = JSON.stringify(result.content.nodes[1]);
    expect(text).toContain("50% – ‘navod’.");
    expect(text).toContain('"marks":["bold","imported"]');
    expect(text).toContain('"marks":["italic","imported"]');
    expect(JSON.stringify(result.content.nodes[3])).toContain('"href":"https://primjer.invalid/a"');
  });

  it("reads inline and display formulas, keeping { } \\ ~ intact", () => {
    const result = read(
      String.raw`Prije $\mathcal{A}\setminus\{x\} \sim y$ poslije.

\begin{equation} \frac{a}{b} = c \label{e1} \end{equation}

\[ x^{2} \]

\begin{align} a &= b \\ c &= d \end{align}`,
    );
    const first = result.content.nodes[0] as { children: { type: string; tex?: string }[] };
    expect(first.children.find((c) => c.type === "inlineFormula")?.tex).toBe(
      String.raw`\mathcal{A}\setminus\{x\} \sim y`,
    );
    const formulas = result.content.nodes.filter((n) => n.type === "formula") as { tex: string }[];
    expect(formulas.map((f) => f.tex)).toEqual([
      String.raw`\frac{a}{b}= c`,
      "x^{2}",
      String.raw`\begin{aligned} a&= b \\ c&= d \end{aligned}`,
    ]);
  });

  it("the word chapter in running text does not shift heading levels", () => {
    const result = read(String.raw`\section{A} This chapter is about it.\subsection{B}`);
    expect(result.content.nodes.filter((n) => n.type === "heading")).toMatchObject([
      { level: 1 },
      { level: 2 },
    ]);
  });

  it("a real \\chapter shifts the other levels by one", () => {
    const result = read(String.raw`\chapter{A}\section{B}\subsection{C}\subsubsection{D}`);
    expect(result.content.nodes).toMatchObject([
      { level: 1 },
      { level: 2 },
      { level: 3 },
      { level: 3 },
    ]);
  });

  it("reads lists with levels, ordered and not", () => {
    const result = read(
      String.raw`\begin{itemize}
\item jedan
\item dva
  \begin{enumerate}
  \item pod
  \end{enumerate}
\end{itemize}`,
    );
    expect(result.content.nodes).toMatchObject([
      { type: "bulletItem" },
      { type: "bulletItem" },
      { type: "orderedItem", level: 1 },
    ]);
  });

  it("reads a table with its caption as title and counts a figure as omitted", () => {
    const result = read(
      String.raw`\begin{table}
\caption{Naslov tablice}
\begin{tabular}{cc} A & B \\ \hline 1 & 2 \end{tabular}
\end{table}
\begin{figure}\includegraphics{putanja/slika.png}\caption{Slika}\end{figure}`,
    );
    expect(result.content.nodes[0]).toMatchObject({
      type: "table",
      title: "Naslov tablice",
      header: true,
      rows: [
        ["A", "B"],
        ["1", "2"],
      ],
    });
    expect(result.content.nodes[1]).toMatchObject({ type: "image", title: "Slika" });
    expect(result.omitted).toEqual([{ omittedKind: "image", count: 1 }]);
    expect(JSON.stringify(result.content)).not.toContain("slika.png");
  });

  it("reads citations as citations of known sources, footnotes and code", () => {
    const sources = new Map([["kljuc", SOURCE_KEY]]);
    const result = read(
      String.raw`Tvrdnja \cite[str. 3]{kljuc} i \cite{nepoznat}.\footnote{Napomena.}

\begin{lstlisting}[language=Python]
x = {1: 2}
\end{lstlisting}`,
      sources,
    );
    const paragraph = result.content.nodes[0] as { children: Record<string, unknown>[] };
    expect(paragraph.children).toContainEqual({
      type: "citation",
      sourceId: SOURCE_KEY.id,
      locator: "str. 3",
    });
    expect(paragraph.children).toContainEqual({ type: "footnote", text: "Napomena." });
    expect(result.unresolvedCitations).toEqual(["nepoznat"]);
    expect(result.content.nodes[1]).toMatchObject({ type: "codeBlock", language: "python" });
  });

  it("never follows \\input, \\include or a path: they are counted as ignored", () => {
    const result = read(String.raw`Tekst.\input{/etc/hostname}\include{drugi}`);
    expect(JSON.stringify(result.content)).not.toContain("hostname");
    expect(result.ignored).toBe(2);
  });

  it("a heading takes no atom: its formula stays as text and is counted", () => {
    const result = read(String.raw`\section{Naslov $x$}`);
    expect(result.content.nodes[0]).toMatchObject({ type: "heading" });
    expect(result.omitted).toEqual([{ omittedKind: "equation", count: 1 }]);
  });

  it("round trip: the same file gives the same bytes and every formula survives", () => {
    const body = Array.from({ length: 200 }, (_, i) => `Redak ${i}: $a_{${i}}^{2}$.`).join("\n\n");
    const a = read(body);
    expect(a.contentCanonical).toBe(read(body).contentCanonical);
    const inline = a.content.nodes.flatMap((n) =>
      "children" in n ? n.children.filter((c) => c.type === "inlineFormula") : [],
    );
    expect(inline).toHaveLength(200);
  });

  it.each([
    ["empty file", new Uint8Array(0), "FILE_EMPTY"],
    ["a ZIP container", Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1]), "FORMAT_NOT_ALLOWED"],
    ["a NUL byte", Uint8Array.from([0x61, 0, 0x62]), "FORMAT_NOT_ALLOWED"],
    ["text that is not UTF-8", Uint8Array.from([0x61, 0xff, 0xfe]), "FORMAT_NOT_ALLOWED"],
  ])("refuses %s with the code of the contract", (_name, bytes, code) => {
    expect(readTex(bytes, limits)).toEqual({ ok: false, code });
  });

  it("refuses absurdly nested groups instead of exhausting the stack", () => {
    const deep = `${"{".repeat(500)}x${"}".repeat(500)}`;
    const result = readTex(enc(deep), limits);
    expect(result.ok).toBe(false);
  });

  it("never throws on broken input", () => {
    for (const text of [
      String.raw`\begin{itemize}`,
      String.raw`\end{x} $`,
      "\\",
      "}{",
      "%only a comment",
    ]) {
      expect(() => readTex(enc(text), limits)).not.toThrow();
    }
  });
});
