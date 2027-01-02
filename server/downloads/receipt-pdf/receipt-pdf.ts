import fontkit from "@cantoo/fontkit";
import { PageSizes, PDFDocument, rgb, type PDFFont, type PDFPage } from "@cantoo/pdf-lib";
import { encode } from "uqr";

import {
  DEFAULT_TIME_ZONE,
  submissionContentsSha256,
  summerTimeAt,
  wallDate,
  wallParts,
  type SignedSubmissionReceiptV2,
  type SubmissionElement,
  type SubmissionElementKind,
  type SubmissionReceiptPayloadV2,
  type SubmissionTitles,
} from "../../domain/index.ts";
import { DOCUMENT_FONT_BASE64 } from "../merlin/files/index.ts";

import { RECEIPT_FONT_BASE64 } from "./receipt-font.ts";

export type ReceiptPdfLabels = Readonly<{
  title: string;
  workTitle: string;
  assignmentTitle: string;
  submissionId: string;
  assignmentId: string;
  assignmentVersion: string;
  revision: string;
  requestedAt: string;
  signedAt: string;
  dueAt: string;
  /** The word between a date and its time. */
  at: string;
  /** The twelve months as a date names them. */
  months: readonly string[];
  technical: string;
  onTime: string;
  afterDeadline: string;
  artifactSha256: string;
  verification: string;
  scan: string;
  contents: string;
  contentsSha256: string;
  elementVersion: string;
  elementSha256: string;
  elementKinds: Readonly<Record<SubmissionElementKind, string>>;
}>;

const MARGIN = 54;
const GRAPHITE = rgb(0.12, 0.12, 0.12);
const SECONDARY = rgb(0.3, 0.3, 0.3);
const BLACK = rgb(0, 0, 0);
const FONT_BYTES = Buffer.from(RECEIPT_FONT_BASE64, "base64");
const DOCUMENT_FONT_BYTES = Buffer.from(DOCUMENT_FONT_BASE64, "base64");
/** The confirmation code: Crockford base32 without I, L, O and U, 4 groups of 4, uppercase. */
const CONFIRMATION_CODE = /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/;

function httpOrigin(origin: string): URL {
  const base = new URL(origin);
  if (base.origin !== origin || (base.protocol !== "https:" && base.protocol !== "http:")) {
    throw new Error("receipt PDF requires a configured HTTP origin");
  }
  return base;
}

/** C-6: private receipt lookup values stay in the fragment. */
export function verificationUrl(
  origin: string,
  payload: Pick<SubmissionReceiptPayloadV2, "submissionId" | "artifactSha256">,
): string {
  const url = new URL("/provjera", httpOrigin(origin));
  url.hash = new URLSearchParams({ r: payload.submissionId, o: payload.artifactSha256 }).toString();
  return url.href;
}

/**
 * Dizajn 1.1, korak 4: the public check by the confirmation code. The code stays
 * in the fragment, so it never reaches a request line or a server log.
 */
export function confirmationCodeUrl(origin: string, code: string): string {
  if (!CONFIRMATION_CODE.test(code)) throw new Error("receipt PDF requires a confirmation code");
  return `${new URL("/provjera", httpOrigin(origin)).href}#k=${code}`;
}

function drawQr(page: PDFPage, url: string, x: number, y: number): void {
  const { data, size } = encode(url, { border: 4, ecc: "M" });
  const unit = 156 / size;
  data.forEach((row, rowIndex) =>
    row.forEach((dark, columnIndex) => {
      if (!dark) return;
      page.drawRectangle({
        x: x + columnIndex * unit,
        y: y + (size - 1 - rowIndex) * unit,
        width: unit,
        height: unit,
        color: BLACK,
      });
    }),
  );
}

/** `value` as lines no wider than the page, broken anywhere: a file name may have no space. */
function wrapped(value: string, font: PDFFont, size: number): string[] {
  const width = PageSizes.A4[0] - 2 * MARGIN;
  const lines: string[] = [];
  let line = "";
  for (const character of value) {
    if (line !== "" && font.widthOfTextAtSize(line + character, size) > width) {
      lines.push(line);
      line = "";
    }
    line += character;
  }
  return [...lines, line];
}

/** `value` with every character the font does not have as "?". */
function printable(value: string, font: PDFFont): string {
  const known = new Set(font.getCharacterSet());
  return [...value.normalize("NFC")].map((c) => (known.has(c.codePointAt(0)!) ? c : "?")).join("");
}

/** A title as at most `most` lines, broken between words; a longer one ends in "…". */
function titleLines(value: string, font: PDFFont, size: number, most: number): string[] {
  const width = PageSizes.A4[0] - 2 * MARGIN;
  const lines: string[] = [];
  let line = "";
  for (const word of printable(value.replace(/\s+/gu, " ").trim(), font).split(" ")) {
    const longer = line === "" ? word : `${line} ${word}`;
    if (font.widthOfTextAtSize(longer, size) <= width) {
      line = longer;
      continue;
    }
    if (line !== "") lines.push(line);
    const parts = wrapped(word, font, size);
    line = parts.pop()!;
    lines.push(...parts);
  }
  lines.push(line);
  if (lines.length <= most) return lines;
  let last = lines[most - 1]!;
  while (font.widthOfTextAtSize(`${last}…`, size) > width) last = [...last].slice(0, -1).join("");
  return [...lines.slice(0, most - 1), `${last.trimEnd()}…`];
}

/** An instant of the receipt on the Zagreb clock: 20. studenoga 2026. u 11:00:00 (CET). */
function zagrebTime(instant: string, labels: ReceiptPdfLabels): string {
  const at = Date.parse(instant);
  const date = wallDate(at, DEFAULT_TIME_ZONE);
  const clock = wallParts(at, DEFAULT_TIME_ZONE);
  if (date === null || clock === null) throw new Error("receipt PDF requires valid times");
  const time = [
    Math.floor(clock.minuteOfDay / 60),
    clock.minuteOfDay % 60,
    new Date(at).getUTCSeconds(),
  ]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
  const zone = summerTimeAt(at, DEFAULT_TIME_ZONE) === true ? "CEST" : "CET";
  return `${date.day}. ${labels.months[date.month - 1]} ${date.year}. ${labels.at} ${time} (${zone})`;
}

/**
 * The receipt of a submission whose titles are stored: what a person reads is
 * the work, the assignment and the times on the Zagreb clock; the ids, the
 * exact UTC times and the hash stay, small, at the foot of the page.
 */
function drawReadable(
  page: PDFPage,
  font: PDFFont,
  labels: ReceiptPdfLabels,
  payload: SubmissionReceiptPayloadV2,
  titles: SubmissionTitles,
): void {
  // Both titles at their longest end above the check of the receipt at 310.
  let y = 694;
  const field = (label: string, lines: readonly string[], size: number) => {
    page.drawText(label, { x: MARGIN, y, size: 10, font, color: SECONDARY });
    for (const line of lines) {
      y -= 17;
      page.drawText(line, { x: MARGIN, y, size, font, color: GRAPHITE });
    }
    y -= 23;
  };
  if (titles.workTitle !== null) {
    field(labels.workTitle, titleLines(titles.workTitle, font, 13, 6), 13);
  }
  field(labels.assignmentTitle, titleLines(titles.assignmentTitle, font, 13, 4), 13);
  field(labels.requestedAt, [zagrebTime(payload.requestedAt, labels)], 11);
  field(labels.dueAt, [zagrebTime(payload.dueAt, labels)], 11);
  field(labels.signedAt, [zagrebTime(payload.signedAt, labels)], 11);

  [
    labels.technical,
    `${labels.submissionId}: ${payload.submissionId}`,
    `${labels.assignmentId}: ${payload.assignmentId} · ${labels.assignmentVersion}: ${payload.assignmentVersion} · ${labels.revision}: ${payload.revision}`,
    `${labels.requestedAt}: ${payload.requestedAt} · ${labels.signedAt}: ${payload.signedAt}`,
    `${labels.dueAt}: ${payload.dueAt}`,
    `${labels.artifactSha256}: ${payload.artifactSha256}`,
  ].forEach((line, index) =>
    page.drawText(line, { x: MARGIN, y: 84 - index * 9, size: 7, font, color: SECONDARY }),
  );
}

/**
 * TEH-54: the pages after the receipt with every element of the submission: its
 * kind and file name, its version and the SHA-256 of its bytes, in the order of
 * the stored list, and the digest of that list. A character the embedded font
 * does not have is printed as "?"; the hash still names the exact file.
 */
function drawContents(
  pdf: PDFDocument,
  font: PDFFont,
  labels: ReceiptPdfLabels,
  elements: readonly SubmissionElement[],
): void {
  let page = pdf.addPage(PageSizes.A4);
  let y = 757;
  const line = (value: string, size: number, step: number, color = GRAPHITE) => {
    page.drawText(value, { x: MARGIN, y, size, font, color });
    y -= step;
  };
  line(labels.contents, 20, 34);
  line(labels.contentsSha256, 10, 16, SECONDARY);
  line(submissionContentsSha256(elements), 11, 36);
  for (const { kind, name, version, sha256 } of elements) {
    const label = labels.elementKinds[kind];
    const title = wrapped(name === null ? label : `${label}: ${printable(name, font)}`, font, 11);
    // One element is never split between two pages.
    if (y - title.length * 15 - 15 < MARGIN) {
      page = pdf.addPage(PageSizes.A4);
      y = 757;
    }
    for (const part of title) line(part, 11, 15);
    line(`${labels.elementVersion} ${version}`, 10, 15, SECONDARY);
    line(`${labels.elementSha256} ${sha256}`, 10, 25, SECONDARY);
  }
}

/**
 * Render the same bytes for the same stored receipt, origin, labels, code, elements and titles.
 * With the bound confirmation code the QR opens the check by that code and the
 * code is printed under it (Dizajn 1.1, koraci 4 do 6); without one (a receipt
 * from before the codes) the page is exactly as before. With elements the pages
 * after it list them (TEH-54); with none, or no stored list, there is only the one page.
 * With stored titles the page is the readable one (drawReadable), in the larger
 * font; a submission from before them keeps the page it always had.
 */
export async function renderReceiptPdf(
  receipt: SignedSubmissionReceiptV2,
  origin: string,
  labels: ReceiptPdfLabels,
  confirmationCode: string | null = null,
  elements: readonly SubmissionElement[] | null = null,
  titles: SubmissionTitles | null = null,
): Promise<Uint8Array> {
  const { payload } = receipt;
  const url =
    confirmationCode === null
      ? verificationUrl(origin, payload)
      : confirmationCodeUrl(origin, confirmationCode);
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.registerFontkit(fontkit);
  pdf.setTitle(labels.title);
  const font = await pdf.embedFont(titles === null ? FONT_BYTES : DOCUMENT_FONT_BYTES, {
    subset: true,
  });
  const page = pdf.addPage(PageSizes.A4);

  const text = (value: string, y: number, size: number, color = GRAPHITE) =>
    page.drawText(value, { x: MARGIN, y, size, font, color });
  text(labels.title, 757, 27);
  text(payload.afterDeadline ? labels.afterDeadline : labels.onTime, 728, 12);

  if (titles !== null) {
    drawReadable(page, font, labels, payload, titles);
  } else {
    const fields = [
      [labels.submissionId, payload.submissionId],
      [labels.assignmentId, payload.assignmentId],
      [labels.assignmentVersion, String(payload.assignmentVersion)],
      [labels.revision, String(payload.revision)],
      [labels.requestedAt, payload.requestedAt],
      [labels.signedAt, payload.signedAt],
      [labels.dueAt, payload.dueAt],
      [labels.artifactSha256, payload.artifactSha256],
    ] as const;
    fields.forEach(([label, value], index) => {
      const y = 681 - index * 43;
      text(label, y, 10, SECONDARY);
      text(value, y - 16, 11);
    });
  }

  text(labels.verification, 310, 15);
  text(labels.scan, 287, 11);
  drawQr(page, url, MARGIN - 9, 117);
  if (confirmationCode !== null) text(confirmationCode, 100, 14);
  if (elements !== null && elements.length > 0) drawContents(pdf, font, labels, elements);

  return pdf.save();
}
