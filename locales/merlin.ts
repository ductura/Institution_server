// The words of the Merlin roster and its files (SRV-1109, D-286): the CSV
// header in the order of the row fields, the two answers of a yes-or-no cell
// and the labels the export prints in the PDF and DOCX of a submitted work.
// The notice is the text of the file that stands in place of a work that has
// no PDF and DOCX; it says nothing about the student.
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
  exportLabels: {
    listing: "Ispis",
    table: "Tablica",
    image: "Slika",
    source: "Izvor:",
    imageUnavailable: "Slika nije dostupna.",
    boxes: {
      definition: "Definicija",
      theorem: "Teorem",
      lemma: "Lema",
      corollary: "Korolar",
      example: "Primjer",
      remark: "Napomena",
      proof: "Dokaz",
    },
  },
  notice: {
    fileNamePrefix: "nema-datoteke-",
    notTheWork: "Ova datoteka NIJE predani rad, nego obavijest o radu bez datoteke PDF i DOCX.",
    kinds: {
      slides: "Vrsta rada: prezentacija.",
      sheet: "Vrsta rada: proračunska tablica.",
      newerText: "Vrsta rada: tekst u novijoj verziji zapisa.",
      unreadable: "Vrsta rada: dokument koji nije moguće pretvoriti u datoteku.",
    },
    whereToRead: "Predani rad čita se u Ducturi, u popisu predanih radova ovog zadatka.",
  },
} as const;
