// ED-PAPIR-WORD-SRV: the page shape of an export from the faculty's rules (the rules package of
// the Lekta profile the work follows, server/domain/lekta). The same reading as the web's
// derivePageFormat (Institution_front_web_chrome, page-format-of.ts, facultyPageFormat): the
// margins only from a verified margins rule (or, without one, the rulebook's) of 1 to 5 cm on each
// side, else marginTwips of A4;
// font, size (8 to 24 pt) and spacing (1 to 3) as the package states them, else Times New
// Roman, 12 pt and 1.5.
// With no package the page is A4_PAGE itself, so the file stays byte-equal to an export
// without it.
import { JUSTIFIED_SINCE, type FacultyFormat } from "../../domain/index.ts";
import { A4_PAGE, type PageSetup } from "./docx.ts";

const TWIPS_PER_CM = 1440 / 2.54;
const DEFAULT_FONT = "Times New Roman";
const DEFAULT_SIZE = 12;
const DEFAULT_SPACING = 1.5;

type Sides = { top: number; right: number; bottom: number; left: number };

const within = (v: unknown, low: number, high: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= low && v <= high;
const isMargin = (v: unknown): v is number => within(v, 1, 5);

function sidesIn(value: unknown): Sides | null {
  if (!record(value)) return null;
  const { top, right, bottom, left } = value;
  if (!isMargin(top) || !isMargin(right) || !isMargin(bottom) || !isMargin(left)) return null;
  const twips = (cm: number) => Math.round(cm * TWIPS_PER_CM);
  return { top: twips(top), right: twips(right), bottom: twips(bottom), left: twips(left) };
}

/**
 * The verified `--margins` rule; without one, the verified `--margins-pravilnik-*` rules of the
 * rulebook (FFOS 2025), when they all state the same sides.
 */
function marginsOf(format: FacultyFormat): Sides | null {
  const id = `${format.profileId}--margins`;
  const verified = format.rules.filter((r) => r.status === "verified");
  const own = verified.find((r) => r.ruleId === id);
  if (own) return sidesIn(own.value);
  const stated = verified
    .filter((r) => r.ruleId.startsWith(`${id}-pravilnik-`))
    .map((r) => sidesIn(r.value));
  const [first = null] = stated;
  return stated.every((sides) => JSON.stringify(sides) === JSON.stringify(first)) ? first : null;
}

/**
 * NATPIS-SRV: the place of the captions from the verified rules of the package. Its ids are
 * element-caption-rules, element-caption-table, -figure and the like; a place that two rules
 * state differently is not taken.
 */
function captionsOf(format: FacultyFormat): PageSetup["captions"] {
  const places = (of: "table" | "figure") =>
    new Set(
      format.rules
        .filter(
          (r) =>
            r.status === "verified" && r.ruleId.startsWith(`${format.profileId}--element-caption`),
        )
        .map((r) =>
          record(r.value) && record(r.value.captionPosition)
            ? r.value.captionPosition[of]
            : undefined,
        )
        .filter((place) => place !== undefined),
    );
  const only = (of: "table" | "figure", place: string) => {
    const all = places(of);
    return all.size === 1 && all.has(place);
  };
  const table = only("table", "below");
  const figure = only("figure", "above");
  if (!table && !figure) return undefined;
  return { ...(table ? { table: "below" } : {}), ...(figure ? { figure: "above" } : {}) };
}

/**
 * IZVOZ-PORAVNANJE-SRV: justified text from the verified rules of the package, whose ids are
 * justify, justify-2026 and the like. Rules that disagree say nothing. Only from the version of our
 * printing that knows the rule, so a work submitted under an older one keeps its page.
 */
function justifiedOf(format: FacultyFormat): boolean {
  const id = `${format.profileId}--justify`;
  const rules = format.rules.filter(
    (r) => r.status === "verified" && (r.ruleId === id || r.ruleId.startsWith(`${id}-`)),
  );
  return rules.length > 0 && rules.every((r) => r.value === true);
}

/** The page of an export: A4_PAGE without the faculty's rules, else A4 with their shape. */
function dimensions(format: FacultyFormat | null, printVersion: number): PageSetup {
  if (format === null) return A4_PAGE;
  const margins = marginsOf(format);
  const captions = captionsOf(format);
  // Bounded as the margins are: a size of 8 to 24 pt and a spacing of 1 to 3, else the default,
  // so no zero or negative value reaches w:sz or fo:line-height.
  const size = within(format.size, 8, 24) ? format.size : DEFAULT_SIZE;
  const spacing = within(format.spacing, 1, 3) ? format.spacing : DEFAULT_SPACING;
  return {
    ...A4_PAGE,
    ...(margins === null ? {} : { margins }),
    ...(captions === undefined ? {} : { captions }),
    ...(format.tableLines === "three" ? { tableLines: format.tableLines } : {}),
    ...(format.tableWhole === null ? {} : { tableWhole: true as const }),
    ...(printVersion >= JUSTIFIED_SINCE && justifiedOf(format) ? { justified: true as const } : {}),
    text: {
      font: preferredFont(format.font),
      halfPoints: Math.round(size * 2),
      line: Math.round(spacing * 240),
    },
  };
}

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function preferredFont(value: string | null): string {
  const fonts = value?.split(/[,/]/u)[0]?.trim().split(/\s+/u) ?? [];
  const or = fonts.indexOf("ili");
  return fonts.slice(0, or < 0 ? fonts.length : or).join(" ") || DEFAULT_FONT;
}

/**
 * Preserve the unprofiled historical download. The live preview always has page numbers.
 * `printVersion` is the one of WorkExportFormat; the page of version 1 when it is left out.
 */
export function pageSetupOf(
  profile: FacultyFormat | null,
  target: "general" | "word" | "preview" = "general",
  printVersion = 1,
): PageSetup {
  const page = dimensions(profile, printVersion);
  if (target === "general" || (target === "word" && !profile)) return page;
  const rule = (name: string) =>
    profile?.rules.find(
      (r) => r.status === "verified" && r.ruleId === profile.profileId + "--" + name,
    );
  const pages = rule("page-numbers");
  const section = rule("section-surgery-rules")?.value;
  const main = record(section) ? section.mainMatter : null;
  const front = record(section) ? section.frontMatter : null;
  const restart = record(main) && main.numbering === "decimal" && main.startAt === 1;
  const facts =
    pages?.value === true
      ? [pages.label]
      : typeof pages?.value === "string"
        ? [pages.label, pages.value]
        : [];
  const folded = facts.map((s) =>
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/gu, ""),
  );
  const numbering = folded.filter((s) => /numer|broj|stranic/u.test(s));
  const fromIntro = numbering.some((s) =>
    /od uvoda|uvod\w*\s+pocinje|pocinj\w+.{0,40}uvod|prva numerirana.{0,40}uvod/u.test(s),
  );
  const all = numbering.some((s) => {
    const words = s.split(/\s+/u);
    return words.some((word, i) => {
      if (word !== "sve") return false;
      const next = words[i + 1] === "se" ? i + 2 : i + 1;
      const previous = words[i - 1] === "se" ? i - 2 : i - 1;
      return (
        /^stranice.{0,30}numerir/u.test(words.slice(next).join(" ")) ||
        (words[i + 1]?.startsWith("stranice") && words[previous]?.startsWith("numerir"))
      );
    });
  });
  const right = folded.some((s) => /desn\w+\s+(kut|ugl)|dolje desno|u podnozju,? desno/u.test(s));
  const intro = restart || rule("page-number-start-at-intro")?.value === true || fromIntro;
  return {
    ...page,
    text: page.text ?? { font: DEFAULT_FONT, halfPoints: 24, line: 360 },
    layout: {
      numberStart: intro ? "intro" : all ? "all" : "body",
      numberPosition: right ? "right" : "center",
      romanFront: restart
        ? record(front) && front.numbering === "roman"
        : fromIntro && numbering.some((s) => /rimsk/u.test(s)),
    },
  };
}

const twoDecimals = (value: number) => Math.round(value * 100) / 100;

/** The same page in the units of the web's sheet (work.page-shape.get): cm, points, lines. */
export function pageShapeOf(profile: FacultyFormat) {
  const { margins, marginTwips, text, layout } = pageSetupOf(profile, "preview");
  if (text === undefined || layout === undefined) throw new Error("page shape: no text or layout");
  const cm = (side: keyof Sides) =>
    twoDecimals((margins === undefined ? marginTwips : margins[side]) / TWIPS_PER_CM);
  return {
    font: text.font,
    size: text.halfPoints / 2,
    spacing: twoDecimals(text.line / 240),
    margins: { top: cm("top"), right: cm("right"), bottom: cm("bottom"), left: cm("left") },
    numberStart: layout.numberStart,
    numberPosition: layout.numberPosition,
    romanFront: layout.romanFront,
  };
}
