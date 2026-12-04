import { academicWindow, checkTerms } from "./checks.ts";
import { extractErf } from "./extract-erf.ts";
import { extractFpz } from "./extract-fpz.ts";
import type { createFetcher } from "./fetcher.ts";
import { pdfToText } from "./pdf-text.ts";
import { buildProposal, diffProposals } from "./proposal.ts";
import type {
  Extraction,
  FacultyReport,
  FetchedSource,
  Proposal,
  RunReport,
  RunState,
  SourceConfig,
} from "./types.ts";

export type RunInput = {
  sources: SourceConfig[];
  fetcher: Pick<ReturnType<typeof createFetcher>, "get">;
  previous: RunState | null;
  /** Only these keys (all with an extractor when empty). */
  only: string[];
  now: () => Date;
};

export type RunOutput = { proposals: Proposal[]; report: RunReport; state: RunState };

const decode = (source: FetchedSource) => new TextDecoder("utf-8").decode(source.bytes);

async function extract(
  source: SourceConfig,
  fetched: Map<string, FetchedSource>,
): Promise<Extraction | string> {
  const page = fetched.get(source.examPageUrl);
  if (source.extractor === "erf") {
    return page ? extractErf(decode(page), source.examPageUrl) : "stranica nije dohvaćena";
  }
  if (source.extractor === "fpz") {
    const pdf = fetched.get(source.academicCalendarUrl);
    if (!page || !pdf) return "stranica ili akademski kalendar nije dohvaćen";
    const calendarText = await pdfToText(pdf.bytes);
    if (calendarText === null) return "PDF nema tekstni sloj";
    return extractFpz({
      pageHtml: decode(page),
      pageUrl: source.examPageUrl,
      calendarText,
      calendarUrl: source.academicCalendarUrl,
    });
  }
  return "nema pravila za izvor";
}

/** Fetch every wanted source, apply the rules, check, diff against the previous run. */
export async function runCollector(input: RunInput): Promise<RunOutput> {
  // A misspelt `--only` key must not turn into a run that quietly collects nothing.
  const unknown = input.only.filter((key) => !input.sources.some((s) => s.key === key));
  if (unknown.length > 0) throw new Error(`--only: nepoznat izvor (${unknown.join(", ")})`);
  const state: RunState = {
    hashes: { ...(input.previous?.hashes ?? {}) },
    proposals: { ...(input.previous?.proposals ?? {}) },
  };
  const proposals: Proposal[] = [];
  const faculties: FacultyReport[] = [];
  const verifiedOn = input.now().toISOString().slice(0, 10);

  for (const source of input.sources) {
    if (input.only.length > 0 && !input.only.includes(source.key)) continue;
    const urls = [source.examPageUrl, source.academicCalendarUrl].filter((u) => u !== "");
    const report: FacultyReport = {
      key: source.key,
      status: "manual",
      manualReasons: [],
      sources: [],
      checks: [],
      diff: {
        firstRun: input.previous?.proposals[source.key] === undefined,
        added: [],
        removed: [],
        changed: [],
      },
    };
    faculties.push(report);
    if (urls.length === 0) {
      report.manualReasons.push("izvor nije pronađen");
      continue;
    }
    const fetched = new Map<string, FetchedSource>();
    for (const url of urls) {
      const result = await input.fetcher.get(url);
      if (!result.ok) {
        report.manualReasons.push(`dohvat nije uspio: ${result.code} (${result.detail})`);
        continue;
      }
      fetched.set(url, result.source);
      const before = input.previous?.hashes[url];
      report.sources.push({
        url,
        sha256: result.source.sha256,
        changed: before === undefined ? null : before !== result.source.sha256,
      });
    }
    if (report.manualReasons.length > 0) continue;

    let extraction: Extraction | string;
    try {
      extraction = await extract(source, fetched);
    } catch {
      extraction = "izvor se ne može pročitati (neispravan ili zaštićen dokument)";
    }
    if (typeof extraction === "string") {
      report.manualReasons.push(extraction);
      continue;
    }
    report.manualReasons.push(...extraction.problems);
    const window = academicWindow(extraction.academicYear, extraction.startOfClasses);
    // Fail closed: without a valid academic window the date-scope checks cannot run.
    if (window === null) {
      report.manualReasons.push(
        `akademska godina nije valjana („${extraction.academicYear}”), provjera datuma nije moguća`,
      );
    }
    const checked = checkTerms(extraction.terms, window);
    report.checks = [...(extraction.findings ?? []), ...checked.findings];
    // Every final-check finding needs a person, whether the term was kept or dropped:
    // a dropped duplicate or malformed date means the source contradicts itself.
    // Only omissions the extractor itself vetted (`extraction.findings`) are informational.
    for (const finding of checked.findings) {
      report.manualReasons.push(
        `provjera traži osobu: ${finding.code} (${finding.termId}: ${finding.detail})`,
      );
    }
    if (checked.terms.length === 0) {
      report.manualReasons.push("pravila nisu dala upotrebljiv kalendar");
    }
    // Incomplete or doubtful results are not written and do not replace the baseline.
    if (report.manualReasons.length > 0) continue;
    const proposal = buildProposal({
      source,
      academicYear: extraction.academicYear,
      verifiedOn,
      terms: checked.terms,
      registrationNotes: extraction.registrationNotes,
    });
    report.diff = diffProposals(input.previous?.proposals[source.key] ?? null, proposal);
    report.status = "ok";
    proposals.push(proposal);
    state.proposals[source.key] = proposal;
    for (const s of report.sources) state.hashes[s.url] = s.sha256;
  }
  return { proposals, report: { generatedAt: input.now().toISOString(), faculties }, state };
}
