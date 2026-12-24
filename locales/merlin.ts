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
