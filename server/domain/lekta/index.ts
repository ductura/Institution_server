// Public interface of server/domain/lekta; other folders import only this file.
export {
  lektaDrift,
  parseLektaCatalog,
  parseLektaPackage,
  ruleById,
  type LektaCatalog,
  type LektaPackage,
  type LektaRule,
  type LektaSource,
} from "./package.ts";
// SRV-LEKTA-VEZA: the catalogue of per-profile packages and what format-rules takes from one.
export {
  buildLektaCatalog,
  LEKTA_CATALOG,
  LEKTA_CATALOG_SKIPPED,
  LEKTA_PACKAGE_DATA,
  lektaPackageOf,
  type LektaSkipped,
  type LektaSkipReason,
} from "./catalog.ts";
export { citationPackageOf, LEKTA_CITATION_PACKAGE_IDS } from "./citation-packages.ts";
// LEKTA-PRAVILA-PRI-PREDAJI: the rules of the releases served before the one in paketi/.
export {
  LEKTA_FIRST_RELEASE,
  LEKTA_HISTORY,
  LEKTA_RELEASE,
  lektaRulesFrom,
  lektaRulesOf,
  pastRules,
  withPastDocuments,
  type LektaPastProfile,
  type LektaPastRelease,
  type LektaRules,
  type LektaRulesOf,
} from "./history.ts";
export {
  FACULTY_CITATION_STYLE,
  FACULTY_CITATION_STYLE_MAX,
  FACULTY_FONT_MAX,
  FACULTY_RULE_CATEGORY_MAX,
  FACULTY_RULE_DEPTH_MAX,
  FACULTY_RULE_FIELDS_MAX,
  FACULTY_RULE_ID_MAX,
  FACULTY_RULE_LABEL_MAX,
  FACULTY_RULE_LIST_MAX,
  FACULTY_RULE_TEXT_MAX,
  FACULTY_RULE_VALUE_MAX,
  FACULTY_RULES_MAX,
  facultyFormatOf,
  type FacultyFormat,
  type FacultyRule,
  type FacultyRuleStatus,
  type FacultyRuleValue,
} from "./format.ts";
export { THREE_LINES, tableLinesOf, type TableLines } from "./table-lines.ts";
export { WHOLE_TABLES, tableWholeOf, type TableWhole } from "./table-whole.ts";
// FAK-4-SRV: the citation style of a work from its faculty.
export {
  LEKTA_CITATION_SPECS,
  lektaCitationStyleOf,
  workCitationStyleOf,
  type LektaCitationSpec,
  type WorkCitationStyle,
} from "./citation-style.ts";
export {
  REPOSITORY_REQUIRED_MAX,
  REPOSITORY_REQUIRED_TEXT_MAX,
  repositoryRequiredOf,
  type RepositoryRequired,
} from "./repository-required.ts";
