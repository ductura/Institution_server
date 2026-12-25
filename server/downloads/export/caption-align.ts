// The side a caption stands on where the faculty states it. The packages of Lekta carry it only in
// the words of the rule (its quote), not in its value, so it is written out here by rule;
// caption-align.test.ts compares it with the quotes, and fails when a package says something else.
import type { FacultyFormat } from "../../domain/index.ts";

export type CaptionAlign = "left" | "center" | "right";

/** Rule -> the side of the caption of a table and of a figure; a side that is not stated is absent. */
export const STATED_ALIGN: Readonly<
  Record<string, { readonly table?: CaptionAlign; readonly figure?: CaptionAlign }>
> = {
  "biolos-diplomski--element-caption-rules": { figure: "center" },
  "biolos-zavrsni--element-caption-rules": { figure: "center" },
  "fazos-diplomski--element-caption-rules": { table: "left", figure: "center" },
  "fazos-zavrsni--element-caption-rules": { table: "left", figure: "center" },
  "ffst-diplomski--element-caption-rules-table": { table: "left" },
  "ffst-zavrsni--element-caption-rules-table": { table: "left" },
  "iv-diplomski--element-caption-rules": { table: "center", figure: "center" },
  "iv-zavrsni--element-caption-rules": { table: "center", figure: "center" },
  "kif-diplomski--element-caption-rules": { figure: "center" },
  "kif-specijalisticki--element-caption-rules": { figure: "center" },
  "rgnf-doktorski--element-caption-rules": { table: "left", figure: "left" },
  "unizd-psihologija-diplomski--element-caption-rules-table": { table: "center" },
  "unizd-psihologija-zavrsni--element-caption-rules-table": { table: "center" },
  "veleknin-zavrsni--element-caption-rules": { table: "left", figure: "center" },
  "vsig-diplomski--element-caption-rules": { figure: "center" },
  "vsig-zavrsni--element-caption-rules": { figure: "center" },
  "zsem-diplomski--element-caption-rules": { table: "center", figure: "center" },
};

/** The stated side of a caption, from the verified rules of the package only. */
export function statedAlign(
  format: FacultyFormat,
  of: "table" | "figure",
): CaptionAlign | undefined {
  for (const { ruleId, status } of format.rules)
    if (status === "verified" && Object.hasOwn(STATED_ALIGN, ruleId)) {
      const align = STATED_ALIGN[ruleId]?.[of];
      if (align !== undefined) return align;
    }
  return undefined;
}
