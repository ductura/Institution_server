/**
 * The image and the cover of document v4 (docs/contracts/document-schema-v4.md
 * §5.2 and §7) and of v5, whose image adds `alt`, `wrap` and `chartSource`
 * (document-schema-v5.md §2.4, §2.6 and §2.7), for `validateRichDocument`.
 * Same rules as the table: nothing is repaired, and a valid value is copied
 * from known fields only.
 */

import { isPlainObject } from "../json/index.ts";
import {
  CHART_KINDS,
  CHART_REGRESSIONS,
  MAX_TABLE_CELLS,
  COVER_FIELD_MAX,
  DOCUMENT_SCHEMA_VERSION_V5,
  IMAGE_ALIGNS,
  IMAGE_USAGE_RIGHTS,
  MAX_IMAGE_LICENSE_CODE_POINTS,
  IMAGE_GROUP_COLUMNS,
  MAX_FIGURE_TEXT_CODE_POINTS,
  MAX_IMAGE_ALT_CODE_POINTS,
  isCrossReferenceTarget,
  isSourceId,
  type ChartKind,
  type ChartRegression,
  type ChartSource,
  type DocumentCover,
  type ImageCrop,
  type ImageGroup,
  type ImageNode,
  type ImageNodeV5,
  type NodeId,
  type RichSchemaVersion,
} from "./schema.ts";
import { checkUnknownFields } from "./validate-sources.ts";
import type { ValidationError } from "./validate.ts";
import { figureTexts, flag, isInteger, tidy, type Raw } from "./validate-table-v4.ts";

export const IMAGE_FIELDS = new Set([
  "type",
  "id",
  "attachmentId",
  "attachmentSha256",
  "crop",
  "widthPercent",
  "align",
  "landscape",
  "title",
  "source",
]);
export const IMAGE_FIELDS_V5 = new Set([
  ...IMAGE_FIELDS,
  "alt",
  "wrap",
  "chartSource",
  "usageRight",
  "license",
  "group",
]);
const GROUP_FIELDS = new Set(["id", "columns", "title"]);
const CHART_SOURCE_FIELDS = new Set([
  "kind",
  "tableId",
  "tableSha256",
  "errorColumns",
  "regression",
]);
const COVER_FIELDS = new Set(Object.keys(COVER_FIELD_MAX));
const CROP_SIDES = ["bottom", "left", "right", "top"] as const;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * §5.2: the attachment fields come together, a crop only with them. The
 * fields of v5 are read in v5 only; in v4 they are the caller's UNKNOWN_FIELD.
 */
export function validateImage(
  raw: Raw,
  path: string,
  version: RichSchemaVersion,
  id: NodeId | null,
  errors: ValidationError[],
): ImageNodeV5 | null {
  const before = errors.length;
  const hasId = Object.hasOwn(raw, "attachmentId");
  const hasHash = Object.hasOwn(raw, "attachmentSha256");
  if ((hasId || hasHash) && !(hasId && isSourceId(raw.attachmentId))) {
    errors.push({ path: `${path}.attachmentId`, code: "IMAGE_ATTACHMENT_INVALID" });
  }
  const hash = raw.attachmentSha256;
  if ((hasId || hasHash) && !(typeof hash === "string" && SHA256_HEX.test(hash))) {
    errors.push({ path: `${path}.attachmentSha256`, code: "IMAGE_ATTACHMENT_INVALID" });
  }
  const crop = Object.hasOwn(raw, "crop") ? validateCrop(raw.crop, `${path}.crop`, errors) : null;
  if (crop && !hasId) {
    errors.push({ path: `${path}.crop`, code: "IMAGE_CROP_INVALID" });
  }
  if (!isInteger(raw.widthPercent, 20, 100)) {
    errors.push({ path: `${path}.widthPercent`, code: "IMAGE_LAYOUT_INVALID" });
  }
  if (!(IMAGE_ALIGNS as readonly unknown[]).includes(raw.align)) {
    errors.push({ path: `${path}.align`, code: "IMAGE_LAYOUT_INVALID" });
  }
  const landscape = flag(raw, "landscape", path, errors);
  const texts = figureTexts(raw, path, errors);
  const added = version === DOCUMENT_SCHEMA_VERSION_V5 ? imageFieldsV5(raw, path, errors) : {};
  if (id === null || errors.length > before) return null;
  return {
    type: "image",
    id,
    ...(hasId
      ? { attachmentId: raw.attachmentId as string, attachmentSha256: hash as string }
      : {}),
    ...(crop ? { crop } : {}),
    widthPercent: raw.widthPercent as number,
    align: raw.align as ImageNode["align"],
    landscape,
    ...texts,
    ...added,
  };
}

/** v5 §2.4, §2.6 and §2.7; an absent or invalid field is left out. */
function imageFieldsV5(
  raw: Raw,
  path: string,
  errors: ValidationError[],
): Pick<ImageNodeV5, "alt" | "wrap" | "chartSource" | "usageRight" | "license" | "group"> {
  const alt = tidy(raw, "alt", path, MAX_IMAGE_ALT_CODE_POINTS, "IMAGE_ALT_INVALID", errors);
  // Text runs beside the image, on the side `align` leaves free: a centred
  // image leaves none, and one on a landscape page stands alone.
  const hasWrap = Object.hasOwn(raw, "wrap");
  if (hasWrap && (raw.wrap !== true || raw.align === "center" || raw.landscape === true)) {
    errors.push({ path: `${path}.wrap`, code: "IMAGE_WRAP_INVALID" });
  }
  const chartSource = Object.hasOwn(raw, "chartSource")
    ? validateChartSource(raw.chartSource, `${path}.chartSource`, errors)
    : null;
  const usageRight = IMAGE_USAGE_RIGHTS.find((right) => right === raw.usageRight);
  if (Object.hasOwn(raw, "usageRight") && !usageRight) {
    errors.push({ path: `${path}.usageRight`, code: "IMAGE_USAGE_RIGHT_INVALID" });
  }
  const group = Object.hasOwn(raw, "group")
    ? validateGroup(raw.group, `${path}.group`, errors)
    : null;
  // Text does not run beside an image of a group: the group is a grid.
  if (group && hasWrap) errors.push({ path: `${path}.wrap`, code: "IMAGE_WRAP_INVALID" });
  return {
    ...(usageRight ? { usageRight } : {}),
    ...alt,
    ...tidy(raw, "license", path, MAX_IMAGE_LICENSE_CODE_POINTS, "IMAGE_LICENSE_INVALID", errors),
    ...(hasWrap ? { wrap: true } : {}),
    ...(chartSource ? { chartSource } : {}),
    ...(group ? { group } : {}),
  };
}

/** v5 §2.28: a closed object with the id of the figure, its columns and its title. */
function validateGroup(value: unknown, path: string, errors: ValidationError[]): ImageGroup | null {
  if (!isPlainObject(value)) {
    errors.push({ path, code: "IMAGE_GROUP_INVALID" });
    return null;
  }
  checkUnknownFields(value, GROUP_FIELDS, path, errors);
  const { id, columns } = value;
  if (!isSourceId(id) || !(IMAGE_GROUP_COLUMNS as readonly unknown[]).includes(columns)) {
    errors.push({ path, code: "IMAGE_GROUP_INVALID" });
    return null;
  }
  const title = tidy(
    value,
    "title",
    path,
    MAX_FIGURE_TEXT_CODE_POINTS,
    "IMAGE_GROUP_INVALID",
    errors,
  );
  return { id, columns: columns as ImageGroup["columns"], ...title };
}

/**
 * v5 §2.7: a closed object with all three fields. Whether the document holds
 * the table, and whether its data still has that hash, is not checked: a
 * changed or removed table is what the field is there to show.
 */
function validateChartSource(
  value: unknown,
  path: string,
  errors: ValidationError[],
): ChartSource | null {
  if (!isPlainObject(value)) {
    errors.push({ path, code: "IMAGE_CHART_SOURCE_INVALID" });
    return null;
  }
  checkUnknownFields(value, CHART_SOURCE_FIELDS, path, errors);
  const { kind, tableId, tableSha256 } = value;
  if (
    !(CHART_KINDS as readonly unknown[]).includes(kind) ||
    !isCrossReferenceTarget(tableId) ||
    typeof tableSha256 !== "string" ||
    !SHA256_HEX.test(tableSha256)
  ) {
    errors.push({ path, code: "IMAGE_CHART_SOURCE_INVALID" });
    return null;
  }
  const extra: Pick<ChartSource, "errorColumns" | "regression"> = {};
  if (Object.hasOwn(value, "errorColumns")) {
    const columns = value.errorColumns;
    if (kind === "pie" || !isColumnList(columns)) {
      errors.push({ path, code: "IMAGE_CHART_SOURCE_INVALID" });
      return null;
    }
    extra.errorColumns = [...columns];
  }
  if (Object.hasOwn(value, "regression")) {
    const { regression } = value;
    if (kind !== "scatter" || !(CHART_REGRESSIONS as readonly unknown[]).includes(regression)) {
      errors.push({ path, code: "IMAGE_CHART_SOURCE_INVALID" });
      return null;
    }
    extra.regression = regression as ChartRegression;
  }
  return { kind: kind as ChartKind, tableId, tableSha256, ...extra };
}

/** Distinct column indexes of a table, at least one. */
function isColumnList(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAX_TABLE_CELLS &&
    value.every((column) => isInteger(column, 0, MAX_TABLE_CELLS - 1)) &&
    new Set(value).size === value.length
  );
}

function validateCrop(value: unknown, path: string, errors: ValidationError[]): ImageCrop | null {
  if (!isPlainObject(value)) {
    errors.push({ path, code: "IMAGE_CROP_INVALID" });
    return null;
  }
  checkUnknownFields(value, new Set(CROP_SIDES), path, errors);
  const sides = CROP_SIDES.map((side) => value[side]);
  if (!sides.every((side) => isInteger(side, 0, 45)) || sides.every((side) => side === 0)) {
    errors.push({ path, code: "IMAGE_CROP_INVALID" });
    return null;
  }
  const [bottom, left, right, top] = sides as number[];
  return { bottom: bottom!, left: left!, right: right!, top: top! };
}

/** §7: an object with at least one of the student's cover fields. */
export function validateCover(value: unknown, errors: ValidationError[]): DocumentCover | null {
  if (!isPlainObject(value) || Object.keys(value).length === 0) {
    errors.push({ path: "$.cover", code: "COVER_INVALID" });
    return null;
  }
  checkUnknownFields(value, COVER_FIELDS, "$.cover", errors);
  const before = errors.length;
  const cover: DocumentCover = {};
  for (const [key, max] of Object.entries(COVER_FIELD_MAX)) {
    Object.assign(cover, tidy(value, key, "$.cover", max, "COVER_FIELD_INVALID", errors));
  }
  return errors.length > before ? null : cover;
}
