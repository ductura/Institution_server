// ED-POB-35-SRV: the caption Word keeps as a paragraph of its own ("Slika 1. Naslov", in the
// built-in style `caption`) becomes the `title` of the picture or the table beside it. The document
// numbers its figures itself, so the label and the number go; a caption whose number the document
// would not give stays the paragraph it is, as does one that says more than a title can hold.
import {
  type DocumentNodeV5,
  isAllowedTrimmedText,
  MAX_FIGURE_TEXT_CODE_POINTS,
} from "../../domain/index.ts";

const LABEL =
  /^(?:(slika|figure)|tablica|table)\s+([1-9][0-9]{0,4})(?:\s*[.:](?![0-9])\s*|\s+(?:[–—-]\s+)?)(.+)$/isu;

/** The text of a caption; undefined when a part of it would be lost in a title. */
function plainTextOf(node: DocumentNodeV5): string | undefined {
  if (node.type !== "paragraph" || node.layout?.pageBreakBefore === true) return undefined;
  let text = "";
  for (const child of node.children) {
    if (child.type !== "text" || child.marks?.some((mark) => mark !== "imported")) return undefined;
    text += child.text;
  }
  return text.trim();
}

/**
 * The blocks with every caption that fits moved into its figure. `captions` are the ids of the
 * paragraphs in the style of a caption, `kept` those a comment of the file points at, `left` the
 * kinds the import left out: with one missing, the numbers no longer tell which figure is meant.
 */
export function withCaptions(
  nodes: readonly DocumentNodeV5[],
  captions: ReadonlySet<string>,
  kept: ReadonlySet<string | null>,
  left: { has(kind: "image" | "table" | "textBox"): boolean } = new Set(),
): DocumentNodeV5[] {
  if (captions.size === 0) return [...nodes];
  // The place of each picture among the pictures and of each table among the tables.
  const counts = { image: 0, table: 0 };
  const places = nodes.map(({ type }) =>
    type === "image" || type === "table" ? (counts[type] += 1) : 0,
  );
  const titles = new Map<number, string>();
  const gone = new Set<number>();
  nodes.forEach((node, index) => {
    if (!captions.has(node.id) || kept.has(node.id)) return;
    const [, image, number, title] = LABEL.exec(plainTextOf(node) ?? "") ?? [];
    if (!isAllowedTrimmedText(title, MAX_FIGURE_TEXT_CODE_POINTS)) return;
    const type = image === undefined ? "table" : "image";
    if (left.has(type) || (type === "image" && left.has("textBox"))) return;
    const figure = [index - 1, index + 1].find(
      (at) => nodes[at]?.type === type && places[at] === Number(number) && !titles.has(at),
    );
    if (figure === undefined) return;
    titles.set(figure, title);
    gone.add(index);
  });
  return nodes.flatMap((node, index) => {
    if (gone.has(index)) return [];
    const title = titles.get(index);
    return title !== undefined && (node.type === "image" || node.type === "table")
      ? [{ ...node, title }]
      : [node];
  });
}
