// Public interface of server/database/portable-record (SRV-1312; NF-PORTFELJ).
export {
  codeOf,
  createPortableRecordReader,
  type PortableRecordRead,
  type PortableRecordReader,
  type PortableRecordRows,
} from "./portable-record.ts";
export {
  createPortfolioReader,
  MAX_PORTFOLIO_WORKS,
  portfolioSelectionOf,
  type PortfolioItemRows,
  type PortfolioRead,
  type PortfolioReader,
  type PortfolioWorkKind,
} from "./portfolio.ts";
// OC-83: the record of the published grade of the student's own work.
export {
  createGradeRecordReader,
  type GradeRecordRead,
  type GradeRecordReader,
} from "./grade-record.ts";
