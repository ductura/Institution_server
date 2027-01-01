/**
 * The true width of an image and what the student drew on it
 * (docs/contracts/document-schema-v5.md §2.28 and §2.29), for
 * `validate-image-v4.ts`. The picture itself is never changed: an annotation
 * is a record beside it. Nothing is repaired, and a valid value is copied from
 * known fields only.
 */

import { isPlainObject } from "../json/index.ts";
import { isAllowedTrimmedText } from "./forbidden.ts";
import {
  DOCUMENT_COLORS,
  IMAGE_ANNOTATION_UNIT,
  IMAGE_SCALE_UNITS,
  MAX_IMAGE_ANNOTATIONS,
  MAX_IMAGE_ANNOTATION_NUMBER,
  MAX_IMAGE_ANNOTATION_TEXT_CODE_POINTS,
  MAX_IMAGE_DIMENSION_TEXT_CODE_POINTS,
  MAX_IMAGE_SCALE_WIDTH,
  MIN_IMAGE_DETAIL_SIDE,
  type ImageAnnotation,
  type ImageFrame,
  type ImageNodeV5,
  type ImagePoint,
  type ImageScale,
} from "./schema.ts";
import { checkUnknownFields } from "./validate-sources.ts";
import type { ValidationError } from "./validate.ts";
import { isInteger, type Raw } from "./validate-table-v4.ts";

/** Reads one field: its value, or `null` when it is wrong. An unknown key inside it is reported at `path`. */
type Read = (value: unknown, path: string, errors: ValidationError[]) => unknown;

const whole =
  (min: number, max: number): Read =>
  (value) =>
    isInteger(value, min, max) ? value : null;
const text =
  (max: number): Read =>
  (value) =>
    isAllowedTrimmedText(value, max) ? value : null;
const color: Read = (value) =>
  (DOCUMENT_COLORS as readonly unknown[]).includes(value) ? value : null;

const PLACE = new Set(["x", "y"]);
const place: Read = (value, path, errors): ImagePoint | null => {
  if (!isPlainObject(value)) return null;
  checkUnknownFields(value, PLACE, path, errors);
  const { x, y } = value;
  return isInteger(x, 0, IMAGE_ANNOTATION_UNIT) && isInteger(y, 0, IMAGE_ANNOTATION_UNIT)
    ? { x, y }
    : null;
};
const FRAME = new Set(["x", "y", "width", "height"]);
/** A frame lies inside the picture whole. */
const frame: Read = (value, path, errors): ImageFrame | null => {
  if (!isPlainObject(value)) return null;
  checkUnknownFields(value, FRAME, path, errors);
  const { x, y, width, height } = value;
  return isInteger(x, 0, IMAGE_ANNOTATION_UNIT) &&
    isInteger(y, 0, IMAGE_ANNOTATION_UNIT) &&
    isInteger(width, MIN_IMAGE_DETAIL_SIDE, IMAGE_ANNOTATION_UNIT - x) &&
    isInteger(height, MIN_IMAGE_DETAIL_SIDE, IMAGE_ANNOTATION_UNIT - y)
    ? { x, y, width, height }
    : null;
};

const KINDS: Readonly<Record<ImageAnnotation["kind"], Readonly<Record<string, Read>>>> = {
  arrow: { from: place, to: place },
  number: { at: place, value: whole(1, MAX_IMAGE_ANNOTATION_NUMBER) },
  text: { at: place, text: text(MAX_IMAGE_ANNOTATION_TEXT_CODE_POINTS) },
  dimension: { from: place, to: place, text: text(MAX_IMAGE_DIMENSION_TEXT_CODE_POINTS) },
  scaleBar: { at: place, length: whole(1, MAX_IMAGE_SCALE_WIDTH) },
  detail: { source: frame, target: frame },
};

/** Both fields stand only on an image with a picture; an absent or invalid one is left out. */
export function validateImageAnnotations(
  raw: Raw,
  path: string,
  errors: ValidationError[],
): Pick<ImageNodeV5, "scale" | "annotations"> {
  const pictured = Object.hasOwn(raw, "attachmentId");
  const scale = Object.hasOwn(raw, "scale")
    ? validateScale(raw.scale, pictured, `${path}.scale`, errors)
    : null;
  if (!Object.hasOwn(raw, "annotations")) return scale ? { scale } : {};
  const annotations = validateAnnotations(
    raw.annotations,
    pictured,
    scale,
    `${path}.annotations`,
    errors,
  );
  return { ...(scale ? { scale } : {}), ...(annotations ? { annotations } : {}) };
}

const SCALE_FIELDS = new Set(["unit", "width"]);
function validateScale(
  value: unknown,
  pictured: boolean,
  path: string,
  errors: ValidationError[],
): ImageScale | null {
  if (!isPlainObject(value)) {
    errors.push({ path, code: "IMAGE_SCALE_INVALID" });
    return null;
  }
  checkUnknownFields(value, SCALE_FIELDS, path, errors);
  const { unit, width } = value;
  if (
    !pictured ||
    !isInteger(width, 1, MAX_IMAGE_SCALE_WIDTH) ||
    !(IMAGE_SCALE_UNITS as readonly unknown[]).includes(unit)
  ) {
    errors.push({ path, code: "IMAGE_SCALE_INVALID" });
    return null;
  }
  return { width, unit: unit as ImageScale["unit"] };
}

function validateAnnotations(
  value: unknown,
  pictured: boolean,
  scale: ImageScale | null,
  path: string,
  errors: ValidationError[],
): ImageAnnotation[] | null {
  if (
    !pictured ||
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_IMAGE_ANNOTATIONS
  ) {
    errors.push({ path, code: "IMAGE_ANNOTATIONS_INVALID" });
    return null;
  }
  const before = errors.length;
  const annotations = Array.from(value, (item: unknown, index) =>
    validateAnnotation(item, scale, `${path}[${index}]`, errors),
  );
  return errors.length > before ? null : (annotations as ImageAnnotation[]);
}

/** One error for an item however much of it is wrong, beside one for each unknown key. */
function validateAnnotation(
  value: unknown,
  scale: ImageScale | null,
  path: string,
  errors: ValidationError[],
): ImageAnnotation | null {
  const own =
    isPlainObject(value) && typeof value.kind === "string" && Object.hasOwn(KINDS, value.kind)
      ? { ...KINDS[value.kind as ImageAnnotation["kind"]], color }
      : null;
  if (own === null) {
    errors.push({ path, code: "IMAGE_ANNOTATION_INVALID" });
    return null;
  }
  const raw = value as Raw;
  checkUnknownFields(raw, new Set(["kind", ...Object.keys(own)]), path, errors);
  const entries = Object.entries(own).map(
    ([name, read]) => [name, read(raw[name], `${path}.${name}`, errors)] as const,
  );
  const annotation = { kind: raw.kind, ...Object.fromEntries(entries) } as ImageAnnotation;
  if (entries.some(([, field]) => field === null) || !holdsTogether(annotation, scale)) {
    errors.push({ path, code: "IMAGE_ANNOTATION_INVALID" });
    return null;
  }
  return annotation;
}

/** A line has two ends, and a scale bar a scale it is no longer than. */
function holdsTogether(annotation: ImageAnnotation, scale: ImageScale | null): boolean {
  switch (annotation.kind) {
    case "arrow":
    case "dimension":
      return annotation.from.x !== annotation.to.x || annotation.from.y !== annotation.to.y;
    case "scaleBar":
      return scale !== null && annotation.length <= scale.width;
    default:
      return true;
  }
}
