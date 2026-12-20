import type { FacultyFormat, PageSetup } from "../../domain/index.ts";
import { A4_PAGE } from "./docx.ts";

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const cm = (n: unknown): n is number => typeof n === "number" && n >= 1 && n <= 5;
const twips = (n: number) => Math.round((n * 1440) / 2.54);

function margins(value: unknown) {
  if (record(value)) {
    const { top, right, bottom, left } = value;
    if (cm(top) && cm(right) && cm(bottom) && cm(left)) {
      return { top: twips(top), right: twips(right), bottom: twips(bottom), left: twips(left) };
    }
  }
  const m = A4_PAGE.marginTwips;
  return { top: m, right: m, bottom: m, left: m };
}

/** Mirror facultyPageFormat in the editor. A page-numbers flag alone specifies no start.
 * Freeze only effective measurements and numbering, never the owner's catalogue or choice. */
export function facultyPageSetup(profile: FacultyFormat | null): PageSetup {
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
  const fonts = profile?.font?.split(/[,/]/u)[0]?.trim().split(/\s+/u) ?? [];
  const or = fonts.indexOf("ili");
  const right = folded.some((s) => /desn\w+\s+(kut|ugl)|dolje desno|u podnozju,? desno/u.test(s));
  const intro = restart || rule("page-number-start-at-intro")?.value === true || fromIntro;
  return {
    ...A4_PAGE,
    layout: {
      margins: margins(rule("margins")?.value),
      font: fonts.slice(0, or < 0 ? fonts.length : or).join(" ") || "Times New Roman",
      size: profile?.size ?? 12,
      spacing: profile?.spacing ?? 1.5,
      numberStart: intro ? "intro" : all ? "all" : "body",
      numberPosition: right ? "right" : "center",
      romanFront: restart
        ? record(front) && front.numbering === "roman"
        : fromIntro && numbering.some((s) => /rimsk/u.test(s)),
    },
  };
}
