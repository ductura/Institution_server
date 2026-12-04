import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createFetcher, type FetchFn } from "./fetcher.ts";
import { extractFpz } from "./extract-fpz.ts";
import { pdfToText } from "./pdf-text.ts";
import { runCollector } from "./run.ts";
import { loadSources } from "./sources.ts";
import type { Proposal, RunState } from "./types.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const expected = (key: string) =>
  JSON.parse(fixture(`expected-${key}.json`).toString("utf8")) as Pick<
    Proposal,
    "terms" | "registrationNotes"
  >;

const FILES: Record<string, string> = {
  "https://www.erf.unizg.hr/studiranje/akademski_zivot/nastava/ispiti": "erf-ispiti.html",
  "https://www.fpz.unizg.hr/hr/studiranje-na-fpz/ispitni-rokovi/": "fpz-ispitni-rokovi.html",
  "https://www.fpz.unizg.hr/file/165f36e347af1eea5b4d174013575dcb.pdf":
    "fpz-akademski-kalendar.pdf",
};

/** Offline fetch: fixtures by URL, robots.txt 404, the request log kept for assertions. */
function fakeNetwork(overrides: Record<string, Buffer> = {}) {
  const log: { url: string; ua: string | undefined; at: number }[] = [];
  let clock = 0;
  const fetchFn: FetchFn = async (url, init) => {
    log.push({ url, ua: init.headers["user-agent"], at: clock });
    const body = overrides[url] ?? (FILES[url] ? fixture(FILES[url]) : null);
    const status = url.endsWith("/robots.txt") ? 404 : body ? 200 : 404;
    const bytes = body ?? Buffer.alloc(0);
    return {
      status,
      arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    };
  };
  const fetcher = createFetcher({
    fetchFn,
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
  });
  return { fetcher, log };
}

const sources = loadSources(new URL("./izvori.json", import.meta.url));
const NOW = () => new Date("2026-12-04T10:00:00Z");

describe("runCollector with the saved ERF and FPZ snapshots", () => {
  it("gives exactly the calendar of the owner's input for ERF and FPZ", async () => {
    const { fetcher } = fakeNetwork();
    const out = await runCollector({
      sources,
      fetcher,
      previous: null,
      only: ["erf", "fpz"],
      now: NOW,
    });
    expect(out.report.faculties.map((f) => [f.key, f.status, f.manualReasons])).toEqual([
      ["erf", "ok", []],
      ["fpz", "ok", []],
    ]);
    for (const key of ["erf", "fpz"]) {
      const proposal = out.proposals.find((p) => p.faculties[0]?.key === key);
      expect(proposal?.schema).toBe("ductura-local-calendar-proposal/1");
      expect(proposal?.academicYear).toBe("2026/2027");
      expect(proposal?.terms).toEqual(expected(key).terms);
      expect(proposal?.registrationNotes).toEqual(expected(key).registrationNotes);
    }
  });

  it("omits the FPZ autumn period before the academic year and reports it", async () => {
    const { fetcher } = fakeNetwork();
    const out = await runCollector({ sources, fetcher, previous: null, only: ["fpz"], now: NOW });
    const fpz = out.report.faculties[0];
    expect(fpz?.checks.map((c) => [c.code, c.action])).toEqual([
      ["OUTSIDE_ACADEMIC_YEAR", "omitted"],
      ["OUTSIDE_ACADEMIC_YEAR", "omitted"],
      ["OUTSIDE_ACADEMIC_YEAR", "omitted"],
    ]);
  });

  it("requests only the listed sources, with the agreed agent, five seconds apart per domain", async () => {
    const { fetcher, log } = fakeNetwork();
    await runCollector({ sources, fetcher, previous: null, only: ["erf", "fpz"], now: NOW });
    expect(log.every((r) => r.ua === "DucturaRokovi/1")).toBe(true);
    expect(log.map((r) => new URL(r.url).pathname)).toEqual([
      "/robots.txt",
      "/studiranje/akademski_zivot/nastava/ispiti",
      "/robots.txt",
      "/hr/studiranje-na-fpz/ispitni-rokovi/",
      "/file/165f36e347af1eea5b4d174013575dcb.pdf",
    ]);
    const fpz = log.filter((r) => r.url.includes("fpz.unizg.hr"));
    for (let i = 1; i < fpz.length; i += 1) {
      expect((fpz[i]?.at ?? 0) - (fpz[i - 1]?.at ?? 0)).toBeGreaterThanOrEqual(5_000);
    }
  });

  it("detects a change by sha256 and lists the differences to the last run", async () => {
    const first = await runCollector({
      sources,
      fetcher: fakeNetwork().fetcher,
      previous: null,
      only: ["erf"],
      now: NOW,
    });
    expect(first.report.faculties[0]?.diff.firstRun).toBe(true);
    expect(first.report.faculties[0]?.sources[0]?.changed).toBeNull();

    const same = await runCollector({
      sources,
      fetcher: fakeNetwork().fetcher,
      previous: first.state,
      only: ["erf"],
      now: NOW,
    });
    expect(same.report.faculties[0]?.sources[0]?.changed).toBe(false);
    expect(same.report.faculties[0]?.diff).toEqual({
      firstRun: false,
      added: [],
      removed: [],
      changed: [],
    });

    const changedPage = Buffer.from(
      fixture("erf-ispiti.html")
        .toString("utf8")
        .replace("25.1. – 19.2.2027.", "25.1. – 12.2.2027."),
    );
    const later = await runCollector({
      sources,
      fetcher: fakeNetwork({
        "https://www.erf.unizg.hr/studiranje/akademski_zivot/nastava/ispiti": changedPage,
      }).fetcher,
      previous: first.state,
      only: ["erf"],
      now: NOW,
    });
    expect(later.report.faculties[0]?.sources[0]?.changed).toBe(true);
    expect(later.report.faculties[0]?.diff.changed).toEqual([
      { id: "erf-winter", field: "endsOn", before: "2027-02-19", after: "2027-02-12" },
    ]);
  });

  it("sends a source without a verified URL or rules to the manual report", async () => {
    const { fetcher, log } = fakeNetwork();
    const out = await runCollector({
      sources,
      fetcher,
      previous: null,
      only: ["pravni-fakultet"],
      now: NOW,
    });
    expect(out.report.faculties[0]).toMatchObject({
      key: "pravni-fakultet",
      status: "manual",
      manualReasons: ["izvor nije pronađen"],
    });
    expect(out.proposals).toEqual([]);
    expect(log).toEqual([]);
  });

  it("sends a source to manual when the page no longer matches the rules, and writes no proposal", async () => {
    const broken = Buffer.from("<html><body><p>Nema rokova.</p></body></html>");
    const out = await runCollector({
      sources,
      fetcher: fakeNetwork({
        "https://www.erf.unizg.hr/studiranje/akademski_zivot/nastava/ispiti": broken,
      }).fetcher,
      previous: null,
      only: ["erf"],
      now: NOW,
    });
    expect(out.report.faculties[0]?.status).toBe("manual");
    expect(out.report.faculties[0]?.manualReasons.length).toBeGreaterThan(0);
    expect(out.proposals).toEqual([]);
  });

  it("does not keep a previous proposal when a source fails (state is untouched)", async () => {
    const first = await runCollector({
      sources,
      fetcher: fakeNetwork().fetcher,
      previous: null,
      only: ["erf"],
      now: NOW,
    });
    const state: RunState = first.state;
    const out = await runCollector({
      sources,
      fetcher: fakeNetwork({
        "https://www.erf.unizg.hr/studiranje/akademski_zivot/nastava/ispiti": Buffer.from("x"),
      }).fetcher,
      previous: state,
      only: ["erf"],
      now: NOW,
    });
    expect(out.state.hashes).toEqual(state.hashes);
  });

  const ERF_URL = "https://www.erf.unizg.hr/studiranje/akademski_zivot/nastava/ispiti";
  const FPZ_PDF = "https://www.fpz.unizg.hr/file/165f36e347af1eea5b4d174013575dcb.pdf";
  const erfHtml = () => fixture("erf-ispiti.html").toString("utf8");

  it("contains a corrupt PDF to its faculty: ERF is still written, FPZ goes to manual", async () => {
    const out = await runCollector({
      sources,
      fetcher: fakeNetwork({ [FPZ_PDF]: Buffer.from("%PDF-1.7 pokvareno") }).fetcher,
      previous: null,
      only: ["erf", "fpz"],
      now: NOW,
    });
    expect(out.report.faculties.map((f) => [f.key, f.status])).toEqual([
      ["erf", "ok"],
      ["fpz", "manual"],
    ]);
    expect(out.proposals.map((p) => p.faculties[0]?.key)).toEqual(["erf"]);
  });

  it("marks a faculty manual when a check keeps a doubtful term, and writes no proposal", async () => {
    const html = Buffer.from(erfHtml().replace("25.1. – 19.2.2027.", "25.2. – 19.2.2027."));
    const out = await runCollector({
      sources,
      fetcher: fakeNetwork({ [ERF_URL]: html }).fetcher,
      previous: null,
      only: ["erf"],
      now: NOW,
    });
    expect(out.report.faculties[0]?.status).toBe("manual");
    expect(out.report.faculties[0]?.checks.map((c) => c.code)).toContain("END_BEFORE_START");
    expect(out.proposals).toEqual([]);
  });

  it("withholds the proposal and keeps the baseline when the rules report a problem", async () => {
    const first = await runCollector({
      sources,
      fetcher: fakeNetwork().fetcher,
      previous: null,
      only: ["erf"],
      now: NOW,
    });
    const html = Buffer.from(
      erfHtml().replace("do 12 sati zadnjeg radnog dana prije ispitnog roka", "do kraja dana"),
    );
    const out = await runCollector({
      sources,
      fetcher: fakeNetwork({ [ERF_URL]: html }).fetcher,
      previous: first.state,
      only: ["erf"],
      now: NOW,
    });
    expect(out.report.faculties[0]?.status).toBe("manual");
    expect(out.proposals).toEqual([]);
    expect(out.state.proposals).toEqual(first.state.proposals);
  });

  it("does not read a line with an unsupported date format as a removed period", async () => {
    const html = Buffer.from(
      erfHtml().replace(
        "Ljetni ispitni rok: 7.6. – 9.7.2027.",
        "Ljetni ispitni rok: od 7. lipnja do 9. srpnja 2027.",
      ),
    );
    const out = await runCollector({
      sources,
      fetcher: fakeNetwork({ [ERF_URL]: html }).fetcher,
      previous: null,
      only: ["erf"],
      now: NOW,
    });
    expect(out.report.faculties[0]?.status).toBe("manual");
    expect(out.report.faculties[0]?.manualReasons.join(" ")).toContain("Ljetni ispitni rok");
    expect(out.proposals).toEqual([]);
  });

  it("reports FPZ calendar periods it cannot read instead of accepting the rest", async () => {
    const original = fixture("fpz-akademski-kalendar.pdf");
    const text = await pdfToText(new Uint8Array(original));
    expect(text).not.toBeNull();
    const mangled = (text ?? "").replace(
      "LJETNI ISPITNI ROK (DVA TERMINA)",
      "LJETNI ISPITNI ROK (PO DOGOVORU)",
    );
    const out = extractFpz({
      pageHtml: fixture("fpz-ispitni-rokovi.html").toString("utf8"),
      pageUrl: "https://www.fpz.unizg.hr/hr/studiranje-na-fpz/ispitni-rokovi/",
      calendarText: mangled,
      calendarUrl: FPZ_PDF,
    });
    expect(out.problems.join(" ")).toContain("ispitnih razdoblja nije prepoznato");
    const clean = extractFpz({
      pageHtml: fixture("fpz-ispitni-rokovi.html").toString("utf8"),
      pageUrl: "https://www.fpz.unizg.hr/hr/studiranje-na-fpz/ispitni-rokovi/",
      calendarText: text ?? "",
      calendarUrl: FPZ_PDF,
    });
    expect(clean.problems.join(" ")).not.toContain("nije prepoznato");
  });

  it("reports an FPZ written-window announcement in an unrecognized format", async () => {
    const text = await pdfToText(new Uint8Array(fixture("fpz-akademski-kalendar.pdf")));
    const page = fixture("fpz-ispitni-rokovi.html").toString("utf8");
    const changed = page.replace(
      "<b>od 1</b><b>. do 5. veljače 2027.</b>",
      "<b>8.–12. veljače 2027.</b>",
    );
    expect(changed).not.toBe(page);
    const run = (pageHtml: string) =>
      extractFpz({
        pageHtml,
        pageUrl: "https://www.fpz.unizg.hr/hr/studiranje-na-fpz/ispitni-rokovi/",
        calendarText: text ?? "",
        calendarUrl: FPZ_PDF,
      });
    expect(run(changed).problems.join(" ")).toContain("najava pisanih termina nije prepoznata");
    expect(run(page).problems.join(" ")).not.toContain("najava pisanih termina");
  });

  it("keeps the extracted start of classes as the academic window start in final validation", async () => {
    const out = await runCollector({
      sources,
      fetcher: fakeNetwork().fetcher,
      previous: null,
      only: ["fpz"],
      now: NOW,
    });
    const text = await pdfToText(new Uint8Array(fixture("fpz-akademski-kalendar.pdf")));
    const direct = extractFpz({
      pageHtml: fixture("fpz-ispitni-rokovi.html").toString("utf8"),
      pageUrl: "https://www.fpz.unizg.hr/hr/studiranje-na-fpz/ispitni-rokovi/",
      calendarText: text ?? "",
      calendarUrl: FPZ_PDF,
    });
    expect(direct.startOfClasses).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(out.report.faculties[0]?.status).toBe("ok");
    const first = out.proposals[0]?.terms[0];
    expect(first && first.startsOn >= (direct.startOfClasses ?? "")).toBe(true);
  });
});

describe("fail closed: unrecognized, ambiguous or contradictory input goes to manual", () => {
  const ERF = "https://www.erf.unizg.hr/studiranje/akademski_zivot/nastava/ispiti";
  const FPZ_PAGE = "https://www.fpz.unizg.hr/hr/studiranje-na-fpz/ispitni-rokovi/";
  const PDF = "https://www.fpz.unizg.hr/file/165f36e347af1eea5b4d174013575dcb.pdf";
  const erf = () => fixture("erf-ispiti.html").toString("utf8");
  /** ERF page with `html` added at the end of its content element. */
  const erfWith = (html: string) => erf().replace("</div>\n</body>", `${html}</div>\n</body>`);
  /** FPZ page with `html` added inside its content element, before the file table. */
  const inFpzContent = (html: string) => (page: string) =>
    page.replace("<p><table", `${html}<p><table`);
  const runErf = (html: string) =>
    runCollector({
      sources,
      fetcher: fakeNetwork({ [ERF]: Buffer.from(html) }).fetcher,
      previous: null,
      only: ["erf"],
      now: NOW,
    });
  const expectManual = async (html: string, reason: string) => {
    expect(html).not.toBe(erf());
    const out = await runErf(html);
    expect(out.report.faculties[0]?.status).toBe("manual");
    expect(out.report.faculties[0]?.manualReasons.join(" ")).toContain(reason);
    expect(out.proposals).toEqual([]);
    expect(out.state.proposals["erf"]).toBeUndefined();
  };

  it("withholds ERF when one period is listed twice with different dates", async () => {
    await expectManual(
      erf().replace(
        "Jesenski ispitni rok: 23.8. – 10.9.2027.",
        "Jesenski ispitni rok: 23.8. – 10.9.2027.<br />\nZimski ispitni rok: 25.1. – 12.2.2027.",
      ),
      "DUPLICATE_ID (erf-winter",
    );
  });

  it("withholds ERF when the heading years are not consecutive", async () => {
    await expectManual(
      erf().replaceAll("2026./2027.", "2026./2028."),
      "akademska godina nije valjana",
    );
  });

  it("withholds ERF when the headings name different academic years", async () => {
    await expectManual(
      erf().replace(
        "Ispitni <u>rok</u> (svi studiji) u ak. god. 2026./2027.",
        "Ispitni <u>rok</u> (svi studiji) u ak. god. 2027./2028.",
      ),
      "različite akademske godine",
    );
  });

  it("withholds ERF instead of dropping an unknown restriction of a term", async () => {
    await expectManual(
      erf().replace(
        "(odnosi se na kolegije koji se izvode u zimskom semestru)",
        "(samo za studente završne godine)",
      ),
      "ograničenje roka nije prepoznato",
    );
  });

  it("withholds ERF instead of dropping an unknown restriction in a heading", async () => {
    await expectManual(
      erf().replace(
        "Ispitni <u>rok</u> (svi studiji)",
        "Ispitni <u>rok</u> (samo preddiplomski studiji)",
      ),
      "ograničenje u naslovu nije prepoznato",
    );
  });

  it("withholds ERF when a term appears before any academic-year heading", async () => {
    await expectManual(
      erf().replace(
        "<h5><strong>Ispitni <u>predrok</u>",
        "<p>Zimski ispitni rok: 25.1. – 19.2.2027.</p>\n<h5><strong>Ispitni <u>predrok</u>",
      ),
      "rok bez naslova akademske godine",
    );
  });

  const fpz = async (calendar: (t: string) => string, page: (h: string) => string = (h) => h) => {
    const text = (await pdfToText(new Uint8Array(fixture("fpz-akademski-kalendar.pdf")))) ?? "";
    const html = fixture("fpz-ispitni-rokovi.html").toString("utf8");
    expect(calendar(text) !== text || page(html) !== html).toBe(true);
    return extractFpz({
      pageHtml: page(html),
      pageUrl: FPZ_PAGE,
      calendarText: calendar(text),
      calendarUrl: PDF,
    });
  };

  it("reports an FPZ period outside the year instead of omitting it, unless it is the previous autumn", async () => {
    const out = await fpz((t) => t.replace("KOLOVOZ 2027.", "KOLOVOZ 2028."));
    expect(out.problems.join(" ")).toContain("izvan akademske godine");
    const clean = await fpz(
      (t) => t,
      (h) => `${h} `,
    );
    expect(clean.problems).toEqual([]);
    expect(clean.findings?.map((f) => f.termId)).toEqual([
      "fpz-autumn",
      "fpz-autumn-written-1",
      "fpz-autumn-written-2",
    ]);
  });

  it("reports an FPZ calendar that names two academic years", async () => {
    const out = await fpz((t) => `${t}\nZA AKADEMSKU GODINU 2027./2028.`);
    expect(out.problems.join(" ")).toContain("više akademskih godina");
  });

  it("reports an FPZ period named before the first month heading", async () => {
    const out = await fpz((t) =>
      t.replace(
        "ZA AKADEMSKU GODINU 2026./2027.",
        "ZA AKADEMSKU GODINU 2026./2027.\nZIMSKI ISPITNI ROK",
      ),
    );
    expect(out.problems.join(" ")).toContain("izvan mjesečnih odjeljaka");
  });

  it("reports a second FPZ registration announcement instead of reading only the first", async () => {
    const out = await fpz(
      (t) => t,
      inFpzContent(
        "<p>Ispiti za kolegije ljetnog semestra moći će se prijavljivat od 1. lipnja 2027.</p>",
      ),
    );
    expect(out.problems.join(" ")).toContain("više najava prijave");
  });

  // Systematic pass: for every rule, text the rule does not consume and text between the
  // parts it recognises must give a problem. One case per rule, on the saved snapshots.
  describe("text no rule consumes", () => {
    it("ERF: a heading in another shape does not keep the previous heading's scope", async () => {
      await expectManual(
        erf().replace(
          "Ispitni <u>rok</u> (svi studiji) u ak. god. 2026./2027.",
          "Ispitni rok u ak. god. 2026./2027. (samo diplomski studij)",
        ),
        "naslov roka nije prepoznat",
      );
      const out = await runErf(
        erf().replace(
          "Ispitni <u>rok</u> (svi studiji) u ak. god. 2026./2027.",
          "Ispitni rok u ak. god. 2026./2027. (samo diplomski studij)",
        ),
      );
      expect(out.report.faculties[0]?.manualReasons.join(" ")).toContain(
        "rok ispod neprepoznatog naslova: „Zimski ispitni rok",
      );
    });

    it("ERF: a term whose kind contradicts its heading", async () => {
      await expectManual(
        erf().replace("Zimski ispitni rok: 25.1.", "Zimski ispitni predrok: 25.1."),
        "vrsta roka ne odgovara naslovu",
      );
    });

    it("ERF: an unread line that carries a date", async () => {
      await expectManual(
        erfWith("<p>Napomena: dodatni termin 3.3.2027. za ponavljače</p>"),
        "ERF: redak nije prepoznat: „Napomena: dodatni termin 3.3.2027. za ponavljače”",
      );
    });

    it("ERF: a restriction on its own line goes to a person, not into the scope note", async () => {
      // Without the scope check these lines carry no date, so the source was accepted as
      // "svi studiji" while the page narrows it.
      for (const restriction of [
        "Napomena: rokovi vrijede samo za kolegije ljetnog semestra.",
        "Ovi rokovi odnose se na preddiplomski studij.",
        "Ne važi za studente prve godine.",
      ]) {
        await expectManual(
          erf().replace("<p>Zimski ispitni rok:", `<p>${restriction}</p><p>Zimski ispitni rok:`),
          `ERF: redak nije prepoznat: „${restriction}”`,
        );
      }
    });

    it("ERF: the registration rule with changed wording is not read as the old rule", async () => {
      await expectManual(
        erf().replace("do 12 sati zadnjeg", "do 10 sati zadnjeg"),
        "ERF: redak nije prepoznat: „Ispiti se mogu prijaviti",
      );
      await expectManual(
        erf().replace(
          "neposredno nakon neradnog dana.",
          "neposredno nakon neradnog dana, osim za ponavljače.",
        ),
        "napomena o prijavi nije pronađena",
      );
    });

    it("ERF: the registration rule stated twice", async () => {
      const line =
        "<p>Ispiti se mogu prijaviti i odjaviti putem Studomata najkasnije do 12 sati zadnjeg radnog dana prije ispitnog roka, stoga vikendom i/ili blagdanima nije moguće izvršiti prijavu/odjavu ispita ukoliko je riječ o ispitnom roku koji se održava neposredno nakon neradnog dana.</p>";
      await expectManual(erfWith(line), "pravilo prijave navedeno više puta");
    });

    const PERIOD_LINE = "1. – 26.2. ZIMSKI ISPITNI ROK (DVA TERMINA)";

    it("FPZ PDF: written windows in words after a period are reported, not dropped", async () => {
      const out = await fpz((t) =>
        t.replace(
          PERIOD_LINE,
          `${PERIOD_LINE}: od 8. do 12. veljače prvi termin i 15.–19.2. drugi termin`,
        ),
      );
      const problems = out.problems.join(" ");
      expect(problems).toContain(
        "pisani termini uz „1.–26.2. ZIMSKI ISPITNI ROK (DVA TERMINA)” nisu prepoznati",
      );
      expect(problems).toContain(
        "FPZ PDF: ostatak retka uz prepoznati unos nije prepoznat: „: od 8. do 12. veljače prvi termin i 15.–19.2. drugi termin”",
      );
    });

    it("FPZ PDF: written windows without the word termin after a colon", async () => {
      const out = await fpz((t) => t.replace(PERIOD_LINE, `${PERIOD_LINE}: 8.–12.2. i 15.–19.2.`));
      expect(out.problems.join(" ")).toContain("nisu prepoznati");
    });

    it("FPZ PDF: exam text in an unknown shape between recognised entries", async () => {
      const out = await fpz((t) =>
        t.replace("17.4. IZVANREDNI", "16.4. dodatni ispitni dan\n17.4. IZVANREDNI"),
      );
      expect(out.problems).toEqual(["FPZ PDF: redak nije prepoznat: „16.4. dodatni ispitni dan”"]);
    });

    it("FPZ PDF: a section heading that is not a month", async () => {
      const out = await fpz((t) => t.replace("OŽUJAK 2027.", "OZUJAK 2027."));
      expect(out.problems.join(" ")).toContain("naslov mjesečnog odjeljka nije prepoznat (2027.)");
    });

    it("FPZ PDF: a date that does not start in its section's month", async () => {
      const out = await fpz((t) => t.replace("17.4. IZVANREDNI", "17.5. IZVANREDNI"));
      expect(out.problems.join(" ")).toContain("ne počinje u mjesecu odjeljka");
    });

    it("FPZ PDF: a repeated second-window line that contradicts the period", async () => {
      const out = await fpz((t) =>
        t.replace(
          "2. – 8.9. JESENSKI ISPITNI ROK (drugi termin)",
          "3. – 8.9. JESENSKI ISPITNI ROK (drugi termin)",
        ),
      );
      expect(out.problems.join(" ")).toContain("ne odgovara drugom pisanom terminu");
    });

    it("FPZ PDF: a legend that carries a date is not skipped as a legend", async () => {
      const out = await fpz((t) => t.replace("Legenda:", "Legenda: 1.9."));
      expect(out.problems).toEqual(["FPZ PDF: redak nije prepoznat: „Legenda: 1.9.”"]);
    });

    it("FPZ page: a changed clause inside the registration announcement", async () => {
      const out = await fpz(
        (t) => t,
        (h) => h.replace("slu&scaron;ano.", "slu&scaron;ano, osim za izvanredne studente."),
      );
      const problems = out.problems.join(" ");
      expect(problems).toContain("napomena o prijavi ispita nije pronađena");
      expect(problems).toContain("FPZ stranica: redak nije prepoznat: „Ispiti za kolegije zimskog");
    });

    it("FPZ page: an extraordinary-period file dated on a day the calendar does not list", async () => {
      const out = await fpz(
        (t) => t,
        (h) =>
          h.replace(
            "Izvanredni ispitni rok - diplomski studiji_07112026.pdf",
            "Izvanredni ispitni rok - diplomski studiji_15012027.pdf",
          ),
      );
      expect(out.problems.join(" ")).toContain("izvanredni rok 2027-01-15 nije u kalendaru");
    });

    it("FPZ page: an exam announcement in an unknown shape", async () => {
      const out = await fpz(
        (t) => t,
        inFpzContent("<p>Dodatni ispitni rok: 22. veljače 2027.</p>"),
      );
      expect(out.problems).toEqual([
        "FPZ stranica: redak nije prepoznat: „Dodatni ispitni rok: 22. veljače 2027.”",
      ]);
    });

    it("FPZ PDF: a start of classes limited to some programmes is not the year's start", async () => {
      const limited = await fpz((t) =>
        t.replace("za prijediplomske\ni diplomske studije", "za diplomske studije"),
      );
      expect(limited.problems.join(" ")).toContain("početak nastave nije pronađen");
      const twice = await fpz((t) =>
        t.replace(
          "Legenda:",
          "Početak nastave u zimskom semestru za izvanredne: 8. 10. 2026.\nLegenda:",
        ),
      );
      expect(twice.problems.join(" ")).toContain("naveden 2 puta");
    });

    // Fail closed, the same way for every extractor (shared `findUnread`): a restriction
    // after a recognised entry, before it or on its own line is never dropped.
    const RESTRICTION = "(samo za diplomske studije)";
    const REST = `ostatak retka uz prepoznati unos nije prepoznat: „${RESTRICTION}”`;

    it("ERF: a restriction after, before or under a recognised line goes to a person", async () => {
      const term = "Zimski ispitni rok: 25.1. – 19.2.2027.";
      const pre =
        "Zimski ispitni predrok: 18. – 22.1.2027. (odnosi se na kolegije koji se izvode u zimskom semestru)";
      const heading = "Ispitni <u>rok</u> (svi studiji) u ak. god. 2026./2027.";
      const registration = "neposredno nakon neradnog dana.";
      // In brackets right after a term the restriction is the term's qualifier (own check).
      await expectManual(
        erf().replace(term, `${term} ${RESTRICTION}`),
        `ERF: ograničenje roka nije prepoznato`,
      );
      // A line is read only in full: anything before or after a recognised entry makes the
      // whole line unknown, and its entry is not read.
      for (const [from, to, problem] of [
        [
          term,
          `${term} samo za diplomske studije`,
          "ERF: redak s rokom nije prepoznat: „Zimski ispitni rok",
        ],
        [
          pre,
          `${pre} ${RESTRICTION}`,
          "ERF: redak s rokom nije prepoznat: „Zimski ispitni predrok",
        ],
        [
          heading,
          `${heading} ${RESTRICTION}`,
          "ERF: naslov roka nije prepoznat: „Ispitni rok (svi studiji)",
        ],
        [
          registration,
          `${registration} ${RESTRICTION}`,
          "ERF: redak nije prepoznat: „Ispiti se mogu",
        ],
        [
          term,
          `${RESTRICTION} ${term}`,
          `ERF: redak nije prepoznat: „${RESTRICTION} Zimski ispitni rok`,
        ],
        [
          pre,
          `${RESTRICTION} ${pre}`,
          `ERF: redak nije prepoznat: „${RESTRICTION} Zimski ispitni predrok`,
        ],
      ] as const) {
        await expectManual(erf().replace(from, to), problem);
      }
      await expectManual(
        erf().replace(term, `${term}<br />\n${RESTRICTION}`),
        `ERF: redak nije prepoznat: „${RESTRICTION}”`,
      );
    });

    it("FPZ PDF: a restriction after or before any recognised entry goes to a person", async () => {
      for (const line of [
        "ZA AKADEMSKU GODINU 2026./2027.",
        "i diplomske studije: 1. 10. 2026.",
        PERIOD_LINE,
        "termin i 6.-10.7. drugi termin pisanog dijela ispita",
        "7.11. IZVANREDNI ISPITNI ROK (8:00 - 20:00 sati)",
        "2. – 8.9. JESENSKI ISPITNI ROK (drugi termin)",
      ]) {
        const after = await fpz((t) => t.replace(line, `${line} ${RESTRICTION}`));
        expect(after.problems, line).toContain(`FPZ PDF: ${REST}`);
      }
      for (const line of [
        "Početak nastave u zimskom semestru",
        PERIOD_LINE,
        "23.6.-16.7. LJETNI",
        "17.4. IZVANREDNI",
        "2. – 8.9. JESENSKI",
      ]) {
        const before = await fpz((t) => t.replace(line, `${RESTRICTION} ${line}`));
        expect(before.problems, line).toContain(`FPZ PDF: ${REST}`);
      }
    });

    it("FPZ PDF: a restriction on its own line under an entry goes to a person", async () => {
      for (const restriction of [RESTRICTION, "(diplomski studij)"]) {
        const out = await fpz((t) => t.replace(PERIOD_LINE, `${PERIOD_LINE}\n${restriction}`));
        expect(out.problems).toContain(`FPZ PDF: redak nije prepoznat: „${restriction}”`);
      }
      const apart = await fpz((t) =>
        t.replace("10. Dan Fakulteta", "10. Dan Fakulteta\nVrijedi samo za redovite studente."),
      );
      expect(apart.problems).toEqual([
        "FPZ PDF: redak nije prepoznat: „Vrijedi samo za redovite studente.”",
      ]);
    });

    it("FPZ page: a restriction after, before or under a recognised entry goes to a person", async () => {
      const cases: [string, string, string][] = [
        [
          "do 19. veljače 2027.</b>",
          `do 19. veljače 2027.</b> ${RESTRICTION}`,
          `FPZ stranica: ${REST}`,
        ],
        [
          "putem ISVU Studomata.&nbsp;",
          `putem ISVU Studomata. ${RESTRICTION}`,
          `FPZ stranica: ${REST}`,
        ],
        [
          "<span>Zimski ispitni rok:",
          `<span>${RESTRICTION} Zimski ispitni rok:`,
          `FPZ stranica: ${REST}`,
        ],
        [
          "</ul>",
          `</ul><p>${RESTRICTION}</p>`,
          `FPZ stranica: redak nije prepoznat: „${RESTRICTION}”`,
        ],
      ];
      for (const [from, to, problem] of cases) {
        const out = await fpz(
          (t) => t,
          (h) => h.replace(from, to),
        );
        expect(out.problems, to).toContain(problem);
      }
    });

    it("FPZ: the reviewer's case, a restriction after the written windows, is withheld", async () => {
      // SRV#1270 r4795129348: this extraction gave no problem and unrestricted terms.
      const line = "drugi termin pisanog dijela ispita";
      const out = await fpz((t) => t.replace(line, `${line} ${RESTRICTION}`));
      expect(out.problems).toEqual([`FPZ PDF: ${REST}`]);
    });

    // SRV#1271 r4795335746: a separate paragraph under a recognised period was dropped.
    it("ERF: any paragraph no rule reads goes to a person, whatever its words", async () => {
      for (const paragraph of [
        "Isključivo za redovite studente.",
        "Za studente upisane prije 2020. ovo se ne primjenjuje.",
        "Ponavljači polažu kod predmetnog nastavnika.",
      ]) {
        await expectManual(
          erf().replace(
            "Ljetni ispitni rok: 7.6. – 9.7.2027.<br />",
            `Ljetni ispitni rok: 7.6. – 9.7.2027.</p><p>${paragraph}</p><p>`,
          ),
          `ERF: redak nije prepoznat: „${paragraph}”`,
        );
        await expectManual(
          erfWith(`<p>${paragraph}</p>`),
          `ERF: redak nije prepoznat: „${paragraph}”`,
        );
      }
    });

    it("ERF: a known paragraph with a changed word is unknown text", async () => {
      await expectManual(
        erf().replace("najviše 4 puta", "najviše 3 puta"),
        "ERF: redak nije prepoznat: „Ispit iz istog kolegija može se polagati najviše 3 puta.",
      );
    });

    it("ERF: only the content element is read, the site around it is not", async () => {
      const chrome = (inner: string) =>
        `<html><body><div class="menu"><p>Studiji</p><p>Upisi samo za ponavljače</p></div>${inner}` +
        `<div class="cms_module"><h3>Ispitni rokovi</h3><p>Ispitni rokovi u ak. god. 2025./2026. (redoviti studiji)</p></div></body></html>`;
      const element = /<div class="text" >[\s\S]*<\/div>/.exec(erf())?.[0] ?? "";
      expect(element).toContain("Ispitni rokovi");
      const out = await runErf(chrome(element));
      expect(out.report.faculties[0]?.manualReasons).toEqual([]);
      expect(out.proposals[0]?.terms).toEqual(expected("erf").terms);
      await expectManual(chrome(""), "ERF: sadržaj stranice („Ispitni rokovi”) nije pronađen");
      await expectManual(
        chrome(`${element}${element}`),
        "ERF: sadržaj stranice („Ispitni rokovi”) nije pronađen ili nije jednoznačan",
      );
    });

    it("ERF: an impossible day is never published", async () => {
      await expectManual(
        erf().replace("25.1. – 19.2.2027.", "25.1. – 29.2.2027."),
        "ERF: nemoguć datum „29.2.2027”",
      );
      await expectManual(
        erf().replace("31.5. – 4.6.2027.", "31.6. – 4.7.2027."),
        "ERF: nemoguć datum „31.6.”",
      );
    });

    // SRV#1271 r4795335749: an impossible registration date or time passed unchecked.
    it("FPZ page: an impossible registration date or time goes to a person", async () => {
      for (const [from, to, value] of [
        [". siječnja 2027", ". veljače 2027", ""],
        ["u 23.59 sati", "u 25.99 sati", "nemoguće vrijeme „25.99 sati”"],
        ["u 23.59 sati", "u 23.60 sati", "nemoguće vrijeme „23.60 sati”"],
      ] as const) {
        const out = await fpz(
          (t) => t,
          (h) => h.replace(from, to),
        );
        if (value === "") {
          // 25 February 2027 exists: the note is read with that date.
          expect(out.problems).toEqual([]);
          expect(out.registrationNotes[0]?.note).toContain("od 25. veljače 2027. u 23:59");
          continue;
        }
        expect(out.problems, to).toContain(`FPZ stranica: ${value}`);
        expect(out.problems.join(" "), to).toContain("nemoguć datum ili vrijeme početka prijava");
        expect(out.registrationNotes, to).toEqual([]);
      }
      const february = await fpz(
        (t) => t,
        (h) =>
          h.replace("od 25</span>", "od 31</span>").replace(". siječnja 2027", ". veljače 2027"),
      );
      expect(february.problems).toContain("FPZ stranica: nemoguć datum „31. veljače 2027”");
    });

    it("FPZ: every other date and time of the sources passes the same check", async () => {
      const cases: [(t: string) => string, (h: string) => string, string][] = [
        [
          (t) => t.replace("(8:00 - 20:00 sati)", "(8:00 - 24:00 sati)"),
          (h) => h,
          "FPZ PDF: nemoguće vrijeme „24:00 sati”",
        ],
        [
          (t) => t.replace("(8:00 - 20:00 sati)", "(20:00 - 8:00 sati)"),
          (h) => h,
          "FPZ PDF: nemoguće vrijeme u „7.11. IZVANREDNI",
        ],
        [
          (t) => t.replace("1. DRŽAVNI BLAGDAN – SVI SVETI", "31. DRŽAVNI BLAGDAN – SVI SVETI"),
          (h) => h,
          "FPZ PDF: nemoguć dan „31.” u odjeljku 2026.",
        ],
        [
          (t) => t.replace("studije: 1. 10. 2026.", "studije: 31. 9. 2026."),
          (h) => h,
          "FPZ PDF: nemoguć datum „31. 9. 2026”",
        ],
        [
          (t) => t,
          (h) =>
            h.replace(
              '<td class="text-nowrap text-end">2. studenog 2026.',
              '<td class="text-nowrap text-end">31. studenog 2026.',
            ),
          "FPZ stranica: nemoguć datum „31. studenog 2026”",
        ],
        [
          (t) => t,
          (h) => h.replace("diplomski studiji_07112026.pdf", "diplomski studiji_31112026.pdf"),
          "FPZ stranica: nemoguć datum u nazivu datoteke",
        ],
        [
          (t) => t,
          (h) => h.replace("od 15.</b>", "od 30.</b>").replace("do 19. veljače", "do 30. veljače"),
          "FPZ stranica: nemoguć datum „30. veljače 2027”",
        ],
      ];
      for (const [calendar, page, problem] of cases) {
        const out = await fpz(calendar, page);
        expect(out.problems.join(" | "), problem).toContain(problem);
      }
    });

    it("FPZ: only the content element of the page is read", async () => {
      const out = await fpz(
        (t) => t,
        (h) =>
          h.replace(
            "</body>",
            "<footer><p>Rokovi vrijede samo za izvanredne studente.</p></footer></body>",
          ),
      );
      expect(out.problems).toEqual([]);
      const missing = await fpz(
        (t) => t,
        (h) => h.replace("cnt-content", "cnt-other"),
      );
      expect(missing.problems.join(" ")).toContain(
        "FPZ stranica: sadržaj („Ispitni rokovi”) nije pronađen",
      );
    });

    // Adversarial review before v9 (podagent): each case gave status ok before the fix.
    it("ERF and FPZ: a literal < … > paragraph is text, not a tag", async () => {
      await expectManual(
        erfWith("<p>&nbsp;< Isključivo za redovite studente. ></p>"),
        "ERF: redak nije prepoznat: „< Isključivo za redovite studente. >”",
      );
      const out = await fpz((t) => t, inFpzContent("<p>< Isključivo za redovite studente. ></p>"));
      expect(out.problems).toEqual([
        "FPZ stranica: redak nije prepoznat: „< Isključivo za redovite studente. >”",
      ]);
    });

    it("a missing period is not a year without it", async () => {
      await expectManual(
        erf().replace("<br />\nJesenski ispitni rok: 23.8. – 10.9.2027.", ""),
        "ERF: rok erf-autumn nije pronađen",
      );
      const autumn = await fpz((t) =>
        t
          .replace(
            "23.8. – 10.9. JESENSKI ISPITNI ROK (DVA TERMINA):\n23.-27.8. prvi termin i 2.-8.9. drugi termin pisanog dijela\nispita\n",
            "",
          )
          .replace("2. – 8.9. JESENSKI ISPITNI ROK (drugi termin)\n", ""),
      );
      expect(autumn.problems).toContain(
        "FPZ PDF: razdoblje fpz-autumn akademske godine nije pronađeno",
      );
      const summer = await fpz((t) =>
        t.replace(
          "23.6.-16.7. LJETNI ISPITNI ROK (DVA TERMINA): 23.-29.6. prvi\ntermin i 6.-10.7. drugi termin pisanog dijela ispita\n",
          "",
        ),
      );
      expect(summer.problems).toContain(
        "FPZ PDF: razdoblje fpz-summer akademske godine nije pronađeno",
      );
    });

    it("a second element of the content class is a section the rules do not read", async () => {
      await expectManual(
        erf().replace(
          "</div>\n</body>",
          '</div><div class="text"><h4>Dodatno</h4><p>Izvanredni ispitni rok: 15.3.2027.</p></div>\n</body>',
        ),
        "ERF: sadržaj stranice („Ispitni rokovi”) nije pronađen ili nije jednoznačan",
      );
    });

    it("FPZ PDF: the start day of a range is checked in the end's month", async () => {
      for (const [from, to, value] of [
        ["NASTAVE: 25. – 29. 1. 2027.", "NASTAVE: 32. – 29. 1. 2027.", "„32.–29. 1. 2027”"],
        ["NASTAVE: 14. – 18. 6. 2027.", "NASTAVE: 31. – 18. 6. 2027.", "„31.–18. 6. 2027”"],
      ] as const) {
        const out = await fpz((t) => t.replace(from, to));
        expect(out.problems, to).toContain(`FPZ PDF: nemoguć datum ${value}`);
      }
    });

    it("FPZ page: a file stamp that is not a known row or eight digits is unknown text", async () => {
      for (const stamp of ["5122026", "050122026"]) {
        const out = await fpz(
          (t) => t,
          (h) => h.replace("diplomski studiji_07112026.pdf", `diplomski studiji_${stamp}.pdf`),
        );
        expect(out.problems.join(" "), stamp).toContain(
          `FPZ stranica: redak nije prepoznat: „Izvanredni ispitni rok - diplomski studiji_${stamp}.pdf”`,
        );
      }
    });

    it("FPZ page: a date outside the file table is unknown text", async () => {
      const out = await fpz((t) => t, inFpzContent("<p>15. ožujka 2027.</p>"));
      expect(out.problems).toEqual(["FPZ stranica: redak nije prepoznat: „15. ožujka 2027.”"]);
    });

    it("FPZ PDF: a stray number in a day grid is not hidden by the grid", async () => {
      const out = await fpz((t) =>
        t.replace("26 27 28 29 30 31\nPočetak", "26 27 28 29 30 31\n7\nPočetak"),
      );
      expect(out.problems).toEqual(["FPZ PDF: mreža dana odjeljka 2026. nije prepoznata"]);
    });

    it("the saved snapshots leave no unread exam text", async () => {
      const out = await fpz(
        (t) => t,
        (h) => `${h} `,
      );
      expect(out.problems).toEqual([]);
      expect((await runErf(`${erf()} `)).report.faculties[0]?.status).toBe("ok");
    });
  });
});
