// The FPZG citation style (fpzg/citation.json), parsed once, for areas that
// render citations as text but may import the domain only through its index
// (RAZ-4: the text blocks of the sentence roles).
import fpzgCitation from "./fpzg/citation.json" with { type: "json" };

import { parseCitationStyle, type CitationStyle } from "./style.ts";

export const FPZG_CITATION_STYLE: CitationStyle = parseCitationStyle(fpzgCitation);
