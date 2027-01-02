// The words of the Merlin roster and its files (SRV-1109, D-286): the CSV
// header in the order of the row fields, the two answers of a yes-or-no cell
// and the labels the export prints in the PDF and DOCX of a submitted work.
export const merlinHr = {
  csvHeader: [
    "Prezime",
    "Ime",
    "Predano",
    "Vrijeme predaje",
    "Nakon roka",
    "Datoteka PDF",
    "Otisak PDF (SHA-256)",
    "Datoteka DOCX",
    "Otisak DOCX (SHA-256)",
  ],
  yes: "da",
  no: "ne",
  // The kind of work as a word of the name of the downloaded file (ED-NOV-21-SRV).
  fileWorkTypes: {
    short_paper: "kratki-rad",
    essay: "esej",
    seminar_paper: "seminarski-rad",
    bachelor_thesis: "završni-rad",
    master_thesis: "diplomski-rad",
    specialist_thesis: "specijalistički-rad",
    doctoral_thesis: "doktorski-rad",
  },
  exportLabels: {
    listing: "Ispis",
    codeRoles: { output: "Izlaz", before: "Prije", after: "Poslije" },
    codeLines: "redci",
    lists: {
      tables: "Popis tablica",
      figures: "Popis slika",
      listings: "Popis ispisa",
      formulas: "Popis jednadžbi",
      appendices: "Popis priloga",
    },
    abbreviations: "Popis kratica",
    appendix: "Prilog",
    // The forms of a cross reference (document v5 §2.34): "sl. 3", "bilješka 4", "na str. 12".
    references: {
      footnote: "bilješka",
      page: "na str.",
      short: {
        heading: "pogl.",
        image: "sl.",
        table: "tab.",
        listing: "isp.",
        footnote: "bilj.",
      },
    },
    index: { title: "Kazalo pojmova", see: "vidi", seeAlso: "vidi također" },
    table: "Tablica",
    image: "Slika",
    source: "Izvor:",
    imageUnavailable: "Slika nije dostupna.",
    license: "Licencija:",
    music: { abc: "Notni zapis (ABC)", musicxml: "Notni zapis (MusicXML)" },
    boxes: {
      definition: "Definicija",
      theorem: "Teorem",
      lemma: "Lema",
      corollary: "Korolar",
      example: "Primjer",
      remark: "Napomena",
      proof: "Dokaz",
    },
    // The words the sheet of the editor shows around a citation (DAN-1678).
    citations: {
      citedAfter: "cit. prema",
      missingSource: "(izvor nije u popisu)",
      missingSourceNote: "Izvor nije u popisu.",
      ibid: "Ibid.",
      workCited: "nav. dj.",
      pages: "str.",
      // Before a locator of another kind (document v5 §2.13).
      locators: { chapter: "pogl.", article: "čl.", paragraph: "st.", point: "t." },
      incomplete: "[nepotpuno]",
      // In the entry of a thesis and an interview (document v5 §2.12.1).
      sourceKinds: {
        undergraduate: "završni rad",
        graduate: "diplomski rad",
        specialist: "specijalistički rad",
        doctoral: "doktorski rad",
        interview: "razgovor",
      },
    },
    // Over the notes at the end of the PDF of the Merlin package, which has no footnotes on a page.
    notes: "Bilješke",
    // The files of a work submitted under a version of the printing the server does not know (DAN-1684).
    notPrinted:
      "Rad je predan i sačuvan, ali ga trenutačno nije moguće ispisati, pa ova datoteka ne sadrži tekst rada. Zatražite datoteke ponovno kasnije.",
    // The PDF of a work with more pages than the server prints; the Word file next to it has it whole.
    tooLong:
      "Rad ima previše stranica za ispis u PDF, pa ova datoteka ne sadrži tekst rada. Cijeli rad je u Word datoteci istog naziva.",
    // The list of literature at the end of an export. A work whose last heading is one of
    // `ownHeadings` already has the title, so the list goes under it.
    literature: {
      heading: "Literatura",
      ownHeadings: ["Literatura", "Popis literature", "Bibliografija"],
    },
  },
  // ED-POB-58: the comments of a work in its Word file.
  exportComments: {
    student: "Student",
    teacher: "Nastavnik",
    deleted: "Komentar je obrisan.",
    about: "O tekstu:",
    suggestion: "Prijedlog:",
    suggestedDeletion: "Prijedlog: obrisati označeni tekst.",
  },
  // In the readme of a person's package of all their works, by a work with a text under a version of the
  // printing the server does not know (DAN-1684).
  packageNotPrinted:
    "Predani tekst ovog rada trenutačno nije moguće ispisati u Word i PDF. Točan sadržaj je u datoteci s tekstom u istoj mapi. Zatražite paket ponovno kasnije.",
  // LEKTA-IZVOZ-VERZIJE: the words of rad.txt, the readable copy next to the exact rad.json.
  savedText: {
    exact: "Točan zapis teksta je datoteka rad.json. Ovo je njegov čitljiv prikaz.",
    formatting:
      "Oblikovanje nije sačuvano. Slike nisu priložene, tablice su ispisane red po red, a formule zapisom LaTeX.",
    references:
      "Broj u uglatim zagradama upućuje na popis izvora na kraju, bez obzira na stil navođenja rada.",
    notText: "Ovaj se rad ne može prikazati kao tekst. Cijeli je sadržaj u datoteci rad.json.",
    note: "bilješka",
    notes: "Bilješke",
    sources: "Navedeni izvori",
    imageLeftOut: "slika nije priložena",
  },
} as const;
