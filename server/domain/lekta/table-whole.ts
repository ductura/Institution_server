// Whether a table that fits a page stays whole on it. The official instructions of these profiles ask
// for it (`required`) or advise it (`recommended`); both give the same page, and the student is told
// which it is. A table taller than a page always goes on between its rows. The packages of Lekta have
// no such rule and are taken byte for byte, so the profiles are written out here, each with the
// source in Lekta (data/sources); the words are in server/downloads/export/README.md.
export type TableWhole = "required" | "recommended";

type WholeTables = Readonly<Record<string, { readonly asks: TableWhole; readonly source: string }>>;

const required = (source: string) => ({ asks: "required", source }) as const;
const recommended = (source: string) => ({ asks: "recommended", source }) as const;

export const WHOLE_TABLES: WholeTables = {
  "foi-diplomski": required("foi/foi-predlozak-zavrsni-diplomski-2026.docx"),
  "foi-zavrsni": required("foi/foi-predlozak-zavrsni-diplomski-2026.docx"),
  "grad-diplomski": required("grad/grad-predlozak-2024.txt"),
  "grad-specijalisticki": required("grad/grad-predlozak-specijalisticki.txt"),
  "grad-zavrsni": required("grad/grad-predlozak-2024.txt"),
  "mefos-diplomski": required("mefos/mefos-upute-radovi-2025.txt"),
  "mefos-zavrsni": required("mefos/mefos-upute-radovi-2025.txt"),
  "vub-diplomski": required("vub/vub.txt"),
  "vub-sestrinstvo-diplomski-seminarski": required(
    "vub/vub-upute-seminarski-diplomski-sestrinstvo-2024.txt",
  ),
  "vub-sestrinstvo-seminarski": required("vub/vub-upute-seminarski-2022.txt"),
  "vub-zavrsni-sestrinstvo": required("vub/vub-sestrinstvo-upute-zavrsni.txt"),
  "fdmz-diplomski": recommended("fdmz/fdmz-upute-2025.txt"),
  "fesb-diplomski": recommended("fesb/fesb-upute-diplomski-2017.txt"),
  "fesb-zavrsni": recommended("fesb/fesb-upute-zavrsni-2017.txt"),
  "gradri-diplomski": recommended("gradri/gradri-upute-2022.txt"),
  "gradri-zavrsni": recommended("gradri/gradri-upute-2022.txt"),
  "mefst-diplomski": recommended("mefst/mefst-uputa-diplomski-2021.txt"),
  "oss-specijalisticki": recommended("oss/oss-upute-zavrsni-strucni-2018.txt"),
  "pfri-diplomski": recommended("pfri/pfri-upute-diplomski-2025.txt"),
  "pfri-zavrsni": recommended("pfri/pfri-upute-zavrsni-2025.txt"),
  "riteh-diplomski": recommended("riteh/riteh.txt"),
  "riteh-zavrsni": recommended("riteh/riteh.txt"),
  "uaos-diplomski": recommended("uaos/uaos-pravilnik-2026.txt"),
  "uaos-kmm-seminarski": recommended("uaos/uaos-kmm-upute-studentski-radovi-2019.txt"),
  "uaos-zavrsni": recommended("uaos/uaos-pravilnik-2026.txt"),
  "vus-diplomski": recommended("vus/vus-pravilnik-zavrsni-diplomski-2023.txt"),
  "vus-zavrsni": recommended("vus/vus-pravilnik-zavrsni-diplomski-2023.txt"),
};

export const tableWholeOf = (profileId: string): TableWhole | null =>
  Object.hasOwn(WHOLE_TABLES, profileId) ? WHOLE_TABLES[profileId]!.asks : null;
