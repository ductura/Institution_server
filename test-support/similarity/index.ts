// The agreed answer of the similarity service for a finished check, as its own
// test (test-baza/ugradnja.test.ts in Ductura-plagijat-cisto) prints it.
// Fictional data.
export const SIMILARITY_SOURCE_ID = "711fd6d9781015cb";
const TEXT = "Uvod. Pčelari s otoka bilježe datume cvatnje kadulje.";
export const SIMILARITY_ANSWER = {
  stanje: "gotovo",
  zavrseno: "2026-12-26T10:00:00.000Z",
  tekst: TEXT,
  web: { odlomaka: 2, nepretrazeno: 0, cijeliWeb: true, stranica: 1 },
  literatura: {
    stavki: 2,
    strani: "gotovo",
    nadeno: [
      {
        pocetak: 0,
        kraj: 5,
        naslov: "Cvatnja kadulje na otocima",
        autori: "Barišić, Tena",
        godina: 2019,
        url: "https://hrcak.example/1",
        drugaGodina: true,
        povlacenje: { vrsta: "povucen", datum: "2020-02-06", url: "https://doi.example/r" },
      },
    ],
  },
  izvori: [
    {
      id: SIMILARITY_SOURCE_ID,
      naslov: "Vijest",
      autori: "vijesti.example",
      godina: null,
      poveznica: "https://vijesti.example/otok",
      rijeci: 7,
      iskljucen: false,
      web: { procitano: "2026-12-26T09:59:00.000Z", otisak: "x" },
    },
  ],
  izvjestaj: {
    stanje: "provjeren",
    postotak: 87.5,
    brojeneRijeci: 8,
    podudarneRijeci: 7,
    izuzeto: { mjesta: [{ vrsta: "biljeska", pocetak: 0, kraj: 5 }] },
    podudaranja: [
      {
        izvorId: SIMILARITY_SOURCE_ID,
        kategorija: "uncited",
        pocetak: 6,
        kraj: 53,
        rijeci: 7,
        jednako: [[6, 53]],
        odlomakIzvora: "Pčelari s otoka bilježe datume cvatnje kadulje",
        jednakoIzvora: [[0, 46]],
        okoIzvora: { prije: "", poslije: "." },
        sidroIzvora: "ductura-n0",
      },
    ],
  },
};
