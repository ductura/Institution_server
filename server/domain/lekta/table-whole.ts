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
  "grad-diplomski": required("grad/grad-predlozak-2024.docx"),
  "grad-specijalisticki": required("grad/grad-predlozak-specijalisticki.docx"),
  "grad-zavrsni": required("grad/grad-predlozak-2024.docx"),
  "mefos-diplomski": required("mefos/mefos-upute-radovi-2025.pdf"),
  "mefos-zavrsni": required("mefos/mefos-upute-radovi-2025.pdf"),
  "vub-diplomski": required("vub/vub.pdf"),
  "vub-sestrinstvo-diplomski-seminarski": required(
    "vub/vub-upute-seminarski-diplomski-sestrinstvo-2024.doc",
  ),
  "vub-sestrinstvo-seminarski": required("vub/vub-upute-seminarski-2022.doc"),
  "vub-zavrsni-sestrinstvo": required("vub/vub-sestrinstvo-upute-zavrsni.doc"),
  "fdmz-diplomski": recommended("fdmz/fdmz-upute-2025.pdf"),
  "fesb-diplomski": recommended("fesb/fesb-upute-diplomski-2017.doc"),
  "fesb-zavrsni": recommended("fesb/fesb-upute-zavrsni-2017.doc"),
  "gradri-diplomski": recommended("gradri/gradri-upute-2022.pdf"),
  "gradri-zavrsni": recommended("gradri/gradri-upute-2022.pdf"),
  "mefst-diplomski": recommended("mefst/mefst-uputa-diplomski-2021.pdf"),
  "oss-specijalisticki": recommended("oss/oss-upute-zavrsni-strucni-2018.pdf"),
  "pfri-diplomski": recommended("pfri/pfri-upute-diplomski-2025.pdf"),
  "pfri-zavrsni": recommended("pfri/pfri-upute-zavrsni-2025.pdf"),
  "riteh-diplomski": recommended("riteh/riteh.pdf"),
  "riteh-zavrsni": recommended("riteh/riteh.pdf"),
  "uaos-diplomski": recommended("uaos/uaos-pravilnik-2026.pdf"),
  "uaos-kmm-seminarski": recommended("uaos/uaos-kmm-upute-studentski-radovi-2019.docx"),
  "uaos-zavrsni": recommended("uaos/uaos-pravilnik-2026.pdf"),
  "vus-diplomski": recommended("vus/vus-pravilnik-zavrsni-diplomski-2023.pdf"),
  "vus-zavrsni": recommended("vus/vus-pravilnik-zavrsni-diplomski-2023.pdf"),
};

export const tableWholeOf = (profileId: string): TableWhole | null =>
  Object.hasOwn(WHOLE_TABLES, profileId) ? WHOLE_TABLES[profileId]!.asks : null;
