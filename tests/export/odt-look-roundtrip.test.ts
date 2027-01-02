// Export to ODT, then import as document v5 (ED-POB-101-SRV, 114, 116, 117, 121): what the student set
// comes back the same. Invented text only.
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../locales/index.ts";
import { IMPORT_READ_LIMITS } from "../../server/contracts/index.ts";
import { validateDocumentV5 } from "../../server/domain/index.ts";
import { A4_PAGE, renderWorkOdt } from "../../server/downloads/export/index.ts";
import { readOdtV5 } from "../../server/import/odt/index.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const styleId = (n: number) => `77777777-7777-4777-8777-${String(n).padStart(12, "0")}`;
const t = (text: string, ...marks: unknown[]) => ({ type: "text", text, marks });

type Node = Record<string, unknown> & { type: string; children?: Record<string, unknown>[] };

/** The nodes without ids, the `imported` mark and empty marks; a style by its name. */
function plain(nodes: readonly unknown[], styles: readonly { id: string; name: string }[]) {
  return (nodes as Node[]).map((node) => {
    const { style: named, children, ...rest } = node;
    delete rest.id;
    const style = styles.find((one) => one.id === named)?.name;
    return {
      ...rest,
      ...(named === undefined ? {} : { style }),
      ...(children === undefined
        ? {}
        : {
            children: children.map((child) =>
              child.type === "text"
                ? { ...child, marks: (child.marks as unknown[]).filter((m) => m !== "imported") }
                : child,
            ),
          }),
    };
  });
}

/** The first paragraph after the cover page starts a new page, so one of its own goes first. */
function trip(body: readonly object[], paragraphStyles: readonly { id: string }[] = []) {
  const nodes = [text({}), ...body];
  const checked = validateDocumentV5({
    schemaVersion: 5,
    nodes: nodes.map((node, i) => ({ id: uuid(i + 1), ...node })),
    ...(paragraphStyles.length === 0 ? {} : { paragraphStyles }),
    sources: [],
  });
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  const file = renderWorkOdt({
    body: JSON.stringify(checked.doc),
    revision: 1,
    savedAt: "2026-12-27T10:00:00.000Z",
    labels: merlinHr.exportLabels,
    pageSetup: A4_PAGE,
    citations: { kind: "styled", style: "apa" } as const,
  });
  if (file.status !== "rendered") throw new Error(file.status);
  const read = readOdtV5(file.bytes, IMPORT_READ_LIMITS);
  if (!read.ok) throw new Error(read.code);
  const styles =
    ("paragraphStyles" in read.content ? read.content.paragraphStyles : undefined) ?? [];
  return {
    read,
    styles,
    sent: plain(body, paragraphStyles as never),
    got: plain(read.content.nodes, styles).slice(-body.length),
  };
}

const text = (own: object, ...children: object[]) => ({
  type: "paragraph",
  children: children.length === 0 ? [t("Izmišljeni odlomak")] : children,
  ...own,
});

const OWN_STYLES = [
  {
    id: styleId(1),
    name: "Istaknuto",
    align: "center",
    indent: 1,
    layout: {
      border: { color: "red", sides: ["top", "left"], style: "dashed", width: 8 },
      firstLineIndent: -283,
      keepWithNext: true,
      lineSpacing: 150,
      shading: "gold",
      spaceAfter: 240,
      tabStops: [{ position: 1440, align: "left" }],
    },
    marks: [
      "bold",
      "italic",
      "underline",
      "smallCaps",
      { type: "textColor", color: "blue" },
      { type: "letterSpacing", twips: 20 },
    ],
  },
  { id: styleId(2), name: "Neupotrijebljeni stil", marks: ["underline"] },
];

describe("export to ODT, then import: the look of document v5", () => {
  it.each<[string, object]>([
    ["colour", t("crveno", { type: "textColor", color: "red" })],
    ["marker", t("žuto", { type: "highlight", color: "#f9f4c8" })],
    ["small capitals", t("mala velika", "smallCaps")],
    ["letter spacing", t("razmaknuto", { type: "letterSpacing", twips: 30 })],
    ["tighter letters", t("stisnuto", { type: "letterSpacing", twips: -10 })],
    ["bold and italic", t("oboje", "bold", "italic")],
    ["strike", t("precrtano", "strike")],
    ["superscript", t("gore", "sup")],
    ["subscript", t("dolje", "sub")],
    ["underline", t("crta", "underline")],
    ["underline of its own", t("crta", { type: "underlineStyle", style: "wavy", color: "blue" })],
  ])("keeps the %s of a run", (_name, run) => {
    const { sent, got } = trip([text({}, t("prije "), run, t(" poslije"))]);
    expect(got).toEqual(sent);
  });

  it.each<[string, object]>([
    ["alignment", { align: "justify" }],
    ["indent", { indent: 2 }],
    ["first line", { layout: { firstLineIndent: 567 } }],
    ["spacing", { layout: { lineSpacing: 150, spaceBefore: 120, spaceAfter: 240 } }],
    [
      "border and shading",
      {
        layout: {
          border: { color: "red", sides: ["top", "left"], style: "dashed", width: 8 },
          shading: "gold",
        },
      },
    ],
    ["paging", { layout: { keepTogether: true, keepWithNext: true, widowControl: false } }],
    [
      "tab stops",
      {
        indent: 1,
        layout: {
          tabStops: [
            { position: 720, align: "left" },
            { position: 4320, align: "center", leader: "dots" },
            { position: 8640, align: "right", leader: "line" },
          ],
        },
      },
    ],
  ])("keeps the %s of a paragraph", (_name, own) => {
    const { sent, got } = trip([text({}), text(own), text({})]);
    expect(got).toEqual(sent);
  });

  it("keeps line breaks, tabs and a horizontal rule", () => {
    const { sent, got } = trip([
      text({}, t("prvi"), { type: "hardBreak" }, t("drugi\ttreći")),
      { type: "horizontalRule" },
      text({}),
    ]);
    expect(got).toEqual(sent);
  });

  it("keeps the student's own styles, the unused one too, and no style where there was none", () => {
    const { sent, got, styles } = trip(
      [
        text({}),
        text({ style: styleId(1) }),
        text({ style: styleId(1), align: "right", indent: 2 }),
        text({}),
      ],
      OWN_STYLES,
    );
    expect(got).toEqual(sent);
    expect(styles.map(({ id: _id, ...style }) => style)).toEqual(
      OWN_STYLES.map(({ id: _id, ...style }) => style),
    );
  });

  it("keeps headings without the number the export wrote, footnotes and tables", () => {
    const { read } = trip([
      { type: "heading", level: 1, children: [t("Uvod")] },
      { type: "heading", level: 2, children: [t("2. cilj")] },
      text({}, t("Tekst"), { type: "footnote", text: "Izmišljena bilješka." }, t(" dalje")),
      {
        type: "table",
        header: true,
        stripes: false,
        landscape: false,
        rows: [
          ["A", "B"],
          ["1", "2"],
        ],
      },
    ]);
    const got = plain(read.content.nodes, []);
    expect(got.filter((n) => n.type === "heading")).toEqual([
      { type: "heading", level: 1, children: [t("Uvod")] },
      { type: "heading", level: 2, children: [t("2. cilj")] },
    ]);
    expect(got).toContainEqual(
      text({}, t("Tekst"), { type: "footnote", text: "Izmišljena bilješka." }, t(" dalje")),
    );
    expect(got.find((n) => n.type === "table")).toMatchObject({
      header: true,
      rows: [
        ["A", "B"],
        ["1", "2"],
      ],
    });
    expect(read.omitted).toEqual([]);
  });
});
