// ED-PAPIR-WORD-SRV: the page shape of an export from the faculty's rules (the rules package of
// the Lekta profile the work follows, server/domain/lekta). The same reading as the web's
// derivePageFormat (Institution_front_web_chrome, page-format-of.ts, facultyPageFormat): the
// margins only from a verified margins rule of 1 to 5 cm on each side, else marginTwips of A4;
// font, size (8 to 24 pt) and spacing (1 to 3) as the package states them, else Times New
// Roman, 12 pt and 1.5.
// With no package the page is A4_PAGE itself, so the file stays byte-equal to an export
// without it.
import type { FacultyFormat } from "../../domain/index.ts";
import { A4_PAGE, type PageSetup } from "./docx.ts";

const TWIPS_PER_CM = 1440 / 2.54;
const DEFAULT_FONT = "Times New Roman";
const DEFAULT_SIZE = 12;
const DEFAULT_SPACING = 1.5;

type Sides = { top: number; right: number; bottom: number; left: number };

const within = (v: unknown, low: number, high: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= low && v <= high;
const isMargin = (v: unknown): v is number => within(v, 1, 5);

function marginsOf(format: FacultyFormat): Sides | null {
  const rule = format.rules.find(
    (r) => r.status === "verified" && r.ruleId === `${format.profileId}--margins`,
  );
  const value = rule?.value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { top, right, bottom, left } = value as Record<string, unknown>;
  if (!isMargin(top) || !isMargin(right) || !isMargin(bottom) || !isMargin(left)) return null;
  const twips = (cm: number) => Math.round(cm * TWIPS_PER_CM);
  return { top: twips(top), right: twips(right), bottom: twips(bottom), left: twips(left) };
}

/** The page of an export: A4_PAGE without the faculty's rules, else A4 with their shape. */
export function pageSetupOf(format: FacultyFormat | null): PageSetup {
  if (format === null) return A4_PAGE;
  const margins = marginsOf(format);
  // Bounded as the margins are: a size of 8 to 24 pt and a spacing of 1 to 3, else the default,
  // so no zero or negative value reaches w:sz or fo:line-height.
  const size = within(format.size, 8, 24) ? format.size : DEFAULT_SIZE;
  const spacing = within(format.spacing, 1, 3) ? format.spacing : DEFAULT_SPACING;
  return {
    ...A4_PAGE,
    ...(margins === null ? {} : { margins }),
    text: {
      font: format.font?.trim() || DEFAULT_FONT,
      halfPoints: Math.round(size * 2),
      line: Math.round(spacing * 240),
    },
  };
}
