// What a student drew on an image (docs/contracts/document-schema-v5.md §2.29), as plain shapes in
// twips from the corner of the picture as printed: cropped and sized. The writers of Word and
// OpenDocument only turn a shape into their own markup, so both print the same. The picture itself
// is never changed.
import {
  DOCUMENT_COLOR_HEX,
  IMAGE_ANNOTATION_UNIT,
  type ImageAnnotation,
  type ImageFrame,
  type ImagePoint,
  type ImageScale,
} from "../../domain/index.ts";
import { linesOf, shareOf } from "./table-fit.ts";

type Area = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};
/** Shares of the whole picture cut off at each side, in percent, as `crop` of the document. */
export type CutSides = Readonly<Record<"left" | "right" | "top" | "bottom", number>>;
export type MarkShape =
  | {
      readonly kind: "line";
      readonly from: ImagePoint;
      readonly to: ImagePoint;
      /** Six hexadecimal digits. */
      readonly color: string;
      readonly width: number;
      readonly heads: "none" | "end" | "both";
    }
  | ({
      readonly kind: "text";
      readonly round: boolean;
      readonly text: string;
      readonly color: string;
      readonly fill: string;
      readonly size: number;
    } & Area)
  | ({ readonly kind: "frame"; readonly color: string; readonly line: number } & Area)
  | ({ readonly kind: "picture"; readonly cut: CutSides } & Area);

export const WHITE = "ffffff";
export const TEXT_INSET = 40;
const LINE = 30;
const BAR = 60;
/** The head of an arrow in widths of its line, as Word's large one. */
export const HEAD = 5;
/** The white edge that keeps a line visible on a dark picture, both sides together. */
const EDGE = 30;
const TEXT_SIZE = 180;
const LEAST_TEXT_SIZE = 80;
const TEXT_LINE = 1.25;
const NUMBER_SIDE = 340;
const GAP = 30;

const clamp = (value: number, most: number): number => Math.max(0, Math.min(value, most));

/** A length in thousandths of `unit`, as printed beside its bar: "0,5 mm". The unit is printed as it is stored. */
export const lengthText = (thousandths: number, unit: ImageScale["unit"]): string =>
  `${String(thousandths / 1000).replace(".", ",")} ${unit}`;

type Picture = { readonly width: number; readonly height: number; readonly crop: CutSides };

/**
 * The shapes of `annotations` in the order of the document. One with any place outside the part
 * that is left after cropping is not drawn (§2.29).
 */
export function markShapes(
  annotations: readonly ImageAnnotation[],
  scale: ImageScale | undefined,
  picture: Picture,
): MarkShape[] {
  const { width: W, height: H, crop } = picture;
  const place = ({ x, y }: ImagePoint): ImagePoint => ({
    x: Math.round(
      (((x / IMAGE_ANNOTATION_UNIT) * 100 - crop.left) / (100 - crop.left - crop.right)) * W,
    ),
    y: Math.round(
      (((y / IMAGE_ANNOTATION_UNIT) * 100 - crop.top) / (100 - crop.top - crop.bottom)) * H,
    ),
  });
  const shown = ({ x, y }: ImagePoint): boolean =>
    x * 100 >= crop.left * IMAGE_ANNOTATION_UNIT &&
    x * 100 <= (100 - crop.right) * IMAGE_ANNOTATION_UNIT &&
    y * 100 >= crop.top * IMAGE_ANNOTATION_UNIT &&
    y * 100 <= (100 - crop.bottom) * IMAGE_ANNOTATION_UNIT;
  const end = (f: ImageFrame): ImagePoint => ({ x: f.x + f.width, y: f.y + f.height });
  const area = (f: ImageFrame): Area => {
    const from = place(f);
    const to = place(end(f));
    return { ...from, width: Math.max(1, to.x - from.x), height: Math.max(1, to.y - from.y) };
  };

  const line = (
    from: ImagePoint,
    to: ImagePoint,
    color: string,
    heads: "none" | "end" | "both",
    width = LINE,
  ): MarkShape[] => {
    // The white edge ends where a head begins, so the tip stays sharp.
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    const head = heads === "none" ? 0 : HEAD * width;
    const near = heads === "both" ? head : 0;
    const along = (by: number): ImagePoint => ({
      x: Math.round(from.x + ((to.x - from.x) * by) / length),
      y: Math.round(from.y + ((to.y - from.y) * by) / length),
    });
    const edge: MarkShape[] =
      length > near + head
        ? [
            {
              kind: "line",
              from: along(near),
              to: along(length - head),
              color: WHITE,
              width: width + EDGE,
              heads: "none",
            },
          ]
        : [];
    return [...edge, { kind: "line", from, to, color, width, heads }];
  };
  const frame = (at: Area, color: string): MarkShape[] => [
    { kind: "frame", ...at, color: WHITE, line: LINE + EDGE },
    { kind: "frame", ...at, color, line: LINE },
  ];
  /** A text on white, as wide as it needs and never wider than the picture, kept inside of it. */
  const label = (
    text: string,
    color: string,
    corner: (width: number, height: number) => ImagePoint,
  ): MarkShape => {
    const sizeAt = (size: number) => {
      const natural = [...text].reduce((all, char) => all + shareOf(char), 0) * size;
      const width = Math.min(W, Math.ceil(natural) + 2 * TEXT_INSET + GAP);
      const lines = linesOf(text, Math.max(1, (width - 2 * TEXT_INSET) / size));
      return { width, height: Math.ceil(lines * size * TEXT_LINE) + TEXT_INSET };
    };
    let size = TEXT_SIZE;
    while (size > LEAST_TEXT_SIZE && sizeAt(size).height > H) size -= 10;
    const { width, height } = sizeAt(size);
    const at = corner(width, height);
    return {
      kind: "text",
      round: false,
      x: clamp(at.x, W - width),
      y: clamp(at.y, H - height),
      width,
      height,
      text,
      color,
      fill: WHITE,
      size,
    };
  };

  const shapesOf = (mark: ImageAnnotation): MarkShape[] => {
    const color = DOCUMENT_COLOR_HEX[mark.color].text.slice(1);
    switch (mark.kind) {
      case "arrow":
        if (!shown(mark.from) || !shown(mark.to)) return [];
        return line(place(mark.from), place(mark.to), color, "end");
      case "number": {
        if (!shown(mark.at)) return [];
        const at = place(mark.at);
        return [
          {
            kind: "text",
            round: true,
            x: clamp(at.x - NUMBER_SIDE / 2, W - NUMBER_SIDE),
            y: clamp(at.y - NUMBER_SIDE / 2, H - NUMBER_SIDE),
            width: NUMBER_SIDE,
            height: NUMBER_SIDE,
            text: String(mark.value),
            color: WHITE,
            fill: color,
            size: TEXT_SIZE,
          },
        ];
      }
      case "text":
        return shown(mark.at) ? [label(mark.text, color, () => place(mark.at))] : [];
      case "dimension": {
        if (!shown(mark.from) || !shown(mark.to)) return [];
        const from = place(mark.from);
        const to = place(mark.to);
        return [
          ...line(from, to, color, "both"),
          label(mark.text, color, (width, height) => ({
            x: Math.round((from.x + to.x - width) / 2),
            y: Math.round((from.y + to.y - height) / 2),
          })),
        ];
      }
      case "scaleBar": {
        if (scale === undefined) return [];
        const right = {
          x: mark.at.x + (mark.length / scale.width) * IMAGE_ANNOTATION_UNIT,
          y: mark.at.y,
        };
        if (!shown(mark.at) || !shown(right)) return [];
        const from = place(mark.at);
        const to = place(right);
        return [
          ...line(from, to, color, "none", BAR),
          label(lengthText(mark.length, scale.unit), color, (width, height) => {
            const above = from.y - BAR - GAP - height;
            return {
              x: Math.round((from.x + to.x - width) / 2),
              y: above >= 0 ? above : from.y + BAR + GAP,
            };
          }),
        ];
      }
      case "detail": {
        const { source, target } = mark;
        if (![source, end(source), target, end(target)].every(shown)) return [];
        const from = area(source);
        const room = area(target);
        // The cutting keeps its proportions, in the middle of its frame.
        const grow = Math.min(room.width / from.width, room.height / from.height);
        const width = Math.max(1, Math.round(from.width * grow));
        const height = Math.max(1, Math.round(from.height * grow));
        const at: Area = {
          x: room.x + Math.round((room.width - width) / 2),
          y: room.y + Math.round((room.height - height) / 2),
          width,
          height,
        };
        const percent = (value: number) => (value / IMAGE_ANNOTATION_UNIT) * 100;
        const cut: CutSides = {
          left: percent(source.x),
          top: percent(source.y),
          right: 100 - percent(source.x + source.width),
          bottom: 100 - percent(source.y + source.height),
        };
        return [...frame(from, color), { kind: "picture", ...at, cut }, ...frame(at, color)];
      }
    }
  };
  return annotations.flatMap(shapesOf);
}
