// GET /api/v1/works/{documentId}/repository-package (work.repository-package.get,
// NF-S-REPOZITORIJ-SRV): the package of a defended thesis for the repository, for
// the student owner only. The HTTP edge: a live session cookie (401), the work id
// decoded once by workIdFromPath, then server/database/repository-package for
// everything the package is made of. Another's work, a mentor, the faculty and a
// work that is not a thesis are one 404 (C-23); before the defense it is 409. The
// text is frozen as an export snapshot and rendered to PDF by the same converter
// as work.export-pdf.get; PDF/A is reported only when a verifier confirmed those
// bytes, otherwise it is a plain PDF and the gap `pdfa`. Nothing here says who
// wrote the work (PRODUCT 5 rule 1) and no provenance record is taken in. A throw
// or a row the port could not vouch for is 503 and one line naming a closed reason.
// ED-NOV-02-SRV: GET .../repository-package/v2 (work.repository-package-second.get)
// is the same package with the record the student keeps for the repository and the
// files handed in with the work; the first version answers as before.
import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createRepositoryPackageReader,
  createRepositoryPackageSecondReader,
  type RepositoryPackageReader,
  type RepositoryPackageRecord,
  type RepositoryPackageSource,
} from "../../database/index.ts";
import {
  createSnapshotPdf,
  freezePdfSource,
  localPdfConverter,
  type ConvertDocx,
} from "../../downloads/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Databases,
  type Route,
} from "../index.ts";
import { MERLIN_LABELS } from "../merlin-roster/index.ts";

const contractOf = (id: string) => {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(`no contract ${id}`);
  return found;
};
const CONTRACT = contractOf("work.repository-package.get");
const SECOND = contractOf("work.repository-package-second.get");

const DAY_MS = 24 * 60 * 60 * 1_000;
/** A verifier of PDF/A bytes; none is wired at runtime, so the package is a plain PDF and says so. */
type Verify = Parameters<typeof createSnapshotPdf>[3];
/** The PDF as the contract bounds it: 32 MiB, which is 44 739 244 characters of base64. */
const MAX_PDF_BYTES = 32 * 1024 * 1024;
const GAPS = ["keywords", "language", "licence"] as const;
const GAPS_PLAIN = ["keywords", "language", "licence", "pdfa"] as const;

type Source<More> = Extract<RepositoryPackageSource<More>, { status: "found" }>;
type Printed = Awaited<ReturnType<typeof createSnapshotPdf>>;

/** What both versions say of the thesis from what the institution holds. */
const commonOf = (source: Source<object>) => ({
  title: source.topicTitle ?? source.workTitle,
  creator: source.student,
  advisor: source.advisor,
  committee: source.committee,
  date: source.date,
  type: source.workType,
  publisher: source.institution,
});
const pdfOf = (source: Source<object>, printed: Printed) => ({
  filename: "rad.pdf",
  revision: source.revision,
  format: printed.format,
  pdfBase64: printed.pdf.toString("base64"),
  outputSha256: printed.outputSha256,
  reportHash: printed.reportHash,
});

const firstOf = (source: Source<object>, printed: Printed) => ({
  standard: "dublin-core",
  metadata: {
    ...commonOf(source),
    language: null,
    subject: [],
    description: source.abstract,
  },
  licence: null,
  pdf: pdfOf(source, printed),
  gaps: printed.format === "pdfa-2u" ? GAPS : GAPS_PLAIN,
});

function secondOf(source: Source<RepositoryPackageRecord>, printed: Printed) {
  const { details, attachments } = source;
  const { language } = details;
  const own = <T extends { readonly language: string }>(entries: readonly T[]): T | undefined =>
    entries.find((entry) => entry.language === language);
  const common = commonOf(source);
  const abstract = own(details.abstracts);
  const keywords = own(details.keywords);
  // While no language of the work is chosen, an entry in any language is not missing: only the
  // language is, and the whole record stands in `details`.
  const lacks = (entries: readonly unknown[], entry: unknown) =>
    language === null ? entries.length === 0 : entry === undefined;
  return {
    standard: "dublin-core",
    metadata: {
      ...common,
      title: own(details.titles)?.text ?? common.title,
      language,
      subject: keywords?.words ?? [],
      description: abstract?.text ?? source.abstract,
    },
    details,
    pdf: pdfOf(source, printed),
    attachments: attachments.map(({ id, description, ...file }) => ({
      attachmentId: id,
      kind: file.kind,
      fileName: file.fileName,
      mediaType: file.mediaType,
      byteSize: file.byteSize,
      sha256: file.sha256,
      title: description.title,
      authors: description.authors,
      license: description.license,
    })),
    gaps: [
      ...(lacks(details.abstracts, abstract) ? ["abstract"] : []),
      ...(lacks(details.keywords, keywords) ? ["keywords"] : []),
      ...(language === null ? ["language"] : []),
      ...(details.access === null ? ["licence"] : []),
      ...(printed.format === "pdfa-2u" ? [] : ["pdfa"]),
    ],
  };
}

export const createRepositoryPackageRoute = (
  read: RepositoryPackageReader,
  convert: ConvertDocx | undefined,
  verify?: Verify,
): Route => packageRoute(CONTRACT, firstOf, read, convert, verify);

export const createRepositoryPackageSecondRoute = (
  read: RepositoryPackageReader<RepositoryPackageRecord>,
  convert: ConvertDocx | undefined,
  verify?: Verify,
): Route => packageRoute(SECOND, secondOf, read, convert, verify);

function packageRoute<More>(
  contract: Route["contract"],
  bodyOf: (source: Source<More>, printed: Printed) => object,
  read: RepositoryPackageReader<More>,
  convert: ConvertDocx | undefined,
  verify: Verify | undefined,
): Route {
  return {
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null) return sendProblem(response, 404, "not_found");
      try {
        const source = await read(token, documentId);
        if (source.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (source.status === "not_found") return sendProblem(response, 404, "not_found");
        if (source.status === "not_defended" || source.status === "not_submitted")
          return sendProblem(response, 409, "conflict");
        if (source.status === "unavailable") return sendProblem(response, 503, "unavailable");
        if (convert === undefined) return sendProblem(response, 503, "unavailable");
        const snapshot = await freezePdfSource({
          body: source.body,
          kind: source.kind,
          expiresAt: new Date(Date.parse(source.savedAt) + DAY_MS).toISOString(),
          citations: { kind: "styled", style: source.citationStyle },
          fields: source.fields,
          cover: {
            institution: source.institution,
            unit: "",
            workType: "",
            student: source.student,
            mentor: source.advisor ?? "",
          },
        });
        if (snapshot === null) return sendProblem(response, 503, "unavailable");
        const printed = await createSnapshotPdf(
          snapshot,
          MERLIN_LABELS.exportLabels,
          convert,
          verify,
        );
        if (printed.pdf.byteLength > MAX_PDF_BYTES)
          return sendProblem(response, 503, "unavailable");
        return sendJson(response, 200, bodyOf(source, printed));
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The routes over main's application withActor. */
export const createRepositoryPackageRouteFor = (
  main: Pick<Databases["main"], "withActor">,
  rendererOrigin: string | undefined,
): Route =>
  createRepositoryPackageRoute(
    createRepositoryPackageReader(main.withActor),
    localPdfConverter(rendererOrigin),
  );
export const createRepositoryPackageSecondRouteFor = (
  main: Pick<Databases["main"], "withActor">,
  rendererOrigin: string | undefined,
): Route =>
  createRepositoryPackageSecondRoute(
    createRepositoryPackageSecondReader(main.withActor),
    localPdfConverter(rendererOrigin),
  );
