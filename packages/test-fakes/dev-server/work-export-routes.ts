// The DOCX of a work on the dev fake server (work.export.get, SRV-1310): the
// same reader as the versions list (readerOf). The fake keeps only the
// document of the current revision, so that is the one version it can export
// (the submitted one once the work is submitted); another versionId is the
// same 404. The bytes come from the real export snapshot and renderer, so the
// same version gives the same bytes and the same X-Export-Snapshot-Sha256. The
// real source, its access log row and the submission cut are app.read_work_export.
// The CSV of one sheet of a spreadsheet work (SRV-V14-SHEET-CSV) is served here too.
import { createHash } from "node:crypto";

import { merlinHr, messagesHr } from "../../../locales/index.ts";
import {
  freezeExportSnapshot,
  validateSheetDocument,
  validateVersionedDocument,
  withoutHighlights,
  type CanonicalDocumentV4,
  type RichDocument,
  type UncitedSources,
  type WorkComment,
} from "../../../server/domain/index.ts";
import {
  A4_PAGE,
  abbreviationList,
  type Abbreviation,
  buildExportModel,
  captionLists,
  captionListsOf,
  type CaptionListKind,
  hasListedSources,
  highlightsOf,
  placeComments,
  PPTX_TYPE,
  ODT_TYPE,
  renderDocx,
  renderOdt,
  renderSheetCsv,
  renderSheetXlsx,
  renderSlidesPptx,
  renderWorkText,
  styledCitations,
  uncitedOf,
  slidesBodyKind,
  XLSX_TYPE,
} from "../../../server/downloads/index.ts";
import { WORK_PLAN_HANDLERS } from "./work-plan-routes.ts";
import { pinsOf } from "./assignment-template-routes.ts";
import type { Context, Handlers, Reply } from "./server.ts";
import { readerOf } from "./state.ts";
import { windowOf } from "./collaboration-routes.ts";

const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const DAY_MS = 24 * 60 * 60 * 1000;
/** The fake has no setting of a faculty, so every work has the style of one without a setting. */
const CITATIONS = { kind: "styled", style: "fpzg" } as const;

type State = Asked["state"];
type Work = State["works"][number];
type Style = NonNullable<ReturnType<ReturnType<typeof pinsOf>["get"]>>["citationStyle"];
const CHOICES = new WeakMap<State, Map<string, Style>>();
/** The citation style each student chose for the own work. */
function choicesOf(state: State): Map<string, Style> {
  let all = CHOICES.get(state);
  if (all === undefined) CHOICES.set(state, (all = new Map()));
  return all;
}
function styleOf(state: State, work: Work) {
  const pinned = pinsOf(state).get(work.assignmentId.toLowerCase())?.citationStyle ?? null;
  const family = pinned ?? choicesOf(state).get(work.documentId) ?? null;
  return { id: null, family, confirmed: pinned !== null };
}

/** The comments of the work as the list of comments shows them. */
function commentsOf(state: State, work: Work): WorkComment[] {
  const own = state.comments.filter((c) => c.documentId === work.documentId);
  return own.map((c) => {
    const thread = own.filter((o) => o.threadId === c.threadId);
    const opening = thread[0] === c;
    const place = opening ? state.threadPlace.get(c.threadId) : undefined;
    const also = opening ? (state.threadPlaces.get(c.threadId) ?? []) : [];
    return {
      threadId: c.threadId,
      commentId: c.id,
      position: thread.indexOf(c) + 1,
      authorRole: c.authorId === work.studentId ? "student" : "teacher",
      body: c.deletedAt === null ? c.body : null,
      resolved: state.threads.get(c.threadId) === "resolved",
      createdWindow: windowOf(c.at),
      anchors: (c.anchor === null
        ? also
        : [c.anchor, ...also]) as unknown as WorkComment["anchors"],
      node: place?.type === "node" ? { nodeId: place.nodeId, quote: place.quote } : null,
      suggestion: opening
        ? (state.suggestions.find((s) => s.threadId === c.threadId)?.text ?? null)
        : null,
    };
  });
}

type Asked = Parameters<NonNullable<Handlers["work.export-with-uncited.get"]>>[0];

/** The DOCX of the current revision, with these uncited sources in its literature. */
function docxOf(
  { state, account, params }: Pick<Asked, "state" | "account" | "params">,
  versionId: string | undefined,
  uncited: UncitedSources | undefined | "invalid",
  highlights?: "none",
  lists: readonly CaptionListKind[] = [],
  withComments = false,
  abbreviations: readonly Abbreviation[] = [],
  chapter?: string,
) {
  if (account === null) return { error: "unauthorized" as const };
  const work = state.works.find((w) => w.documentId === params.documentId);
  if (work === undefined || readerOf(state, work, account) === null)
    return { error: "not_found" as const };
  if (uncited === "invalid") return { error: "invalid_input" as const };
  const asked = versionId === undefined ? work.revision : Number(versionId);
  if (work.revision < 1 || asked !== work.revision || work.lastChangeAt === null)
    return { error: "not_found" as const };
  const body = Buffer.from(work.document, "base64").toString("utf8");
  const checked = validateVersionedDocument(JSON.parse(body));
  if (!checked.ok) return { error: "not_found" as const };
  if (!hasListedSources(body, uncited)) return { error: "invalid_input" as const };
  const citations = styledCitations(CITATIONS.style, uncited);
  const snapshot = freezeExportSnapshot({
    document: checked.doc as CanonicalDocumentV4,
    versionId: String(work.revision),
    kind: work.submittedAt === null ? "saved" : "submitted",
    pageSetup: A4_PAGE,
    cover: { institution: "", unit: "", workType: "", student: "", mentor: "" },
    expiresAt: new Date(Date.parse(work.lastChangeAt) + DAY_MS).toISOString(),
    citations,
    ...(highlights && { highlights }),
  });
  const printed = (
    snapshot.highlights === "none"
      ? withoutHighlights(snapshot.document as RichDocument)
      : snapshot.document
  ) as CanonicalDocumentV4;
  const plain = buildExportModel(
    printed,
    merlinHr.exportLabels,
    citations,
    undefined,
    chapter === undefined ? {} : { chapter },
  );
  if (chapter !== undefined && !plain.scope) return { error: "invalid_input" as const };
  const model = withComments
    ? placeComments(plain, printed, {
        list: commentsOf(state, work),
        labels: merlinHr.exportComments,
      })
    : plain;
  return {
    status: 200 as const,
    headers: {
      "cache-control": "private, no-store",
      "x-export-snapshot-sha256": snapshot.sha256,
    },
    body: new Blob(
      [
        renderDocx(
          model,
          snapshot.cover,
          snapshot.pageSetup,
          undefined,
          undefined,
          captionLists(model.blocks, lists, merlinHr.exportLabels.lists),
          undefined,
          abbreviationList(abbreviations, merlinHr.exportLabels.abbreviations),
        ),
      ],
      { type: DOCX_TYPE },
    ),
  };
}

function odtOf(
  { state, account, params }: Pick<Asked, "state" | "account" | "params">,
  versionId: string | undefined,
  lists: readonly CaptionListKind[] = [],
) {
  if (account === null) return { error: "unauthorized" as const };
  const work = state.works.find((w) => w.documentId === params.documentId);
  if (work === undefined || readerOf(state, work, account) === null)
    return { error: "not_found" as const };
  const asked = versionId === undefined ? work.revision : Number(versionId);
  if (work.revision < 1 || asked !== work.revision || work.lastChangeAt === null)
    return { error: "not_found" as const };
  const checked = validateVersionedDocument(
    JSON.parse(Buffer.from(work.document, "base64").toString("utf8")),
  );
  if (!checked.ok) return { error: "not_found" as const };
  const snapshot = freezeExportSnapshot({
    document: checked.doc as CanonicalDocumentV4,
    versionId: String(work.revision),
    kind: work.submittedAt === null ? "saved" : "submitted",
    pageSetup: A4_PAGE,
    cover: { institution: "", unit: "", workType: "", student: "", mentor: "" },
    expiresAt: new Date(Date.parse(work.lastChangeAt) + DAY_MS).toISOString(),
    citations: CITATIONS,
  });
  const model = buildExportModel(
    snapshot.document as CanonicalDocumentV4,
    merlinHr.exportLabels,
    CITATIONS,
  );
  return {
    status: 200 as const,
    headers: {
      "cache-control": "private, no-store",
      "content-disposition": 'attachment; filename="rad.odt"',
      "x-export-snapshot-sha256": snapshot.sha256,
    },
    body: new Blob(
      [
        renderOdt(
          model,
          snapshot.cover,
          snapshot.pageSetup,
          undefined,
          captionLists(model.blocks, lists, merlinHr.exportLabels.lists),
        ),
      ],
      { type: ODT_TYPE },
    ),
  };
}

function choiceOf(
  asked: Context<"work.export-choice.get" | "work.export-comments.get">,
  withComments: boolean,
) {
  const query = new URLSearchParams(asked.query);
  const highlights = highlightsOf(query);
  const uncited = query.has("uncited") ? uncitedOf(query) : undefined;
  return docxOf(
    asked,
    asked.query.versionId,
    highlights === "invalid" ? "invalid" : uncited,
    highlights === "none" ? highlights : undefined,
    [],
    withComments,
  );
}

function sheetWorkbook(
  {
    state,
    account,
    params,
    query,
  }: Context<"work.export-sheet-xlsx.get" | "work.export-sheet-xlsx-verified.get">,
  verified: boolean,
): Reply<"work.export-sheet-xlsx.get"> {
  if (account === null) return { error: "unauthorized" };
  const work = state.works.find((w) => w.documentId === params.documentId);
  if (work === undefined || readerOf(state, work, account) === null) return { error: "not_found" };
  const asked = query.versionId === undefined ? work.revision : Number(query.versionId);
  if (work.revision < 1 || asked !== work.revision) return { error: "not_found" };
  const xlsx = renderSheetXlsx({ body: Buffer.from(work.document, "base64").toString("utf8") });
  if (xlsx.status !== "rendered") return { error: "not_found" };
  return {
    status: 200,
    headers: {
      "cache-control": "private, no-store",
      "x-export-sheet-sha256": xlsx.sheetSha256,
      ...(verified
        ? {
            "content-digest": `sha-256=:${createHash("sha256").update(xlsx.bytes).digest("base64")}:`,
          }
        : {}),
    },
    body: new Blob([xlsx.bytes], { type: XLSX_TYPE }),
  };
}

export const WORK_EXPORT_HANDLERS: Handlers = {
  "work.export.get": (asked) =>
    docxOf(asked, asked.query.versionId, asked.query.format === "docx" ? undefined : "invalid"),
  // ED-POB-106: the same DOCX with the uncited sources the student lists.
  "work.export-with-uncited.get": (asked) =>
    docxOf(asked, asked.query.versionId, uncitedOf(new URLSearchParams(asked.query))),
  // ED-POB-115: the DOCX with the student's choices.
  "work.export-choice.get": (asked) => choiceOf(asked, false),
  // ED-POB-58: the same DOCX with the comments of the work.
  "work.export-comments.get": (asked) => choiceOf(asked, true),
  // SRV-V14-SHEET-CSV: the CSV of one sheet of a spreadsheet work, for the readers of the DOCX.
  // A work whose document is not a valid spreadsheet (a text work) and an unknown
  // sheet are the same 404. The real source is app.read_work_export.
  "work.export-sheet-csv.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    if (
      Object.keys(query).some((key) => key !== "sheet") ||
      (query.sheet !== undefined &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          query.sheet,
        ))
    )
      return { error: "invalid_input" };
    let raw: unknown;
    try {
      raw = JSON.parse(Buffer.from(work.document, "base64").toString("utf8"));
    } catch {
      return { error: "not_found" };
    }
    const checked = validateSheetDocument(raw);
    if (!checked.ok) return { error: "not_found" };
    const csv = renderSheetCsv(checked.doc, query.sheet ?? null);
    if (csv.status !== "ok") return { error: "not_found" };
    return {
      status: 200,
      headers: {
        "cache-control": "private, no-store",
        "content-disposition": 'attachment; filename="rad.csv"',
      },
      body: new Blob([csv.bytes], { type: "text/csv" }),
    };
  },
  // SRV-V14-SHEET-XLSX: the .xlsx of a spreadsheet work; a text work is the same 404 as another's.
  "work.export-sheet-xlsx.get": (ctx) => sheetWorkbook(ctx, false),
  "work.export-sheet-xlsx-verified.get": (ctx) => sheetWorkbook(ctx, true),
  // LEKTA-IZVOZ-VERZIJE: the fake keeps no submission without a record, so the rules are known.
  "work.export-rules.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    if (Object.keys(query).some((key) => key !== "versionId")) return { error: "invalid_input" };
    const asked = query.versionId === undefined ? work.revision : Number(query.versionId);
    if (work.revision < 1 || asked !== work.revision) return { error: "not_found" };
    return { status: 200, body: { rules: "in_force" } };
  },
  // REPRO-OBLIK-LISTA: the fake exports without the faculty's rules, so the page is the usual one.
  "work.page-shape.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    if (Object.keys(query).some((key) => key !== "versionId")) return { error: "invalid_input" };
    const asked = query.versionId === undefined ? work.revision : Number(query.versionId);
    if (work.revision < 1 || asked !== work.revision) return { error: "not_found" };
    return { status: 200, body: { page: null } };
  },
  // FAK-4-SRV: the invented faculty has no style of its own, so only the template of the assignment
  // names one, and without it the student of the work chooses.
  "work.citation-style.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    return { status: 200, body: styleOf(state, work) };
  },
  "work.citation-style.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner")
      return { error: "not_found" };
    if (work.state === "submitted" || styleOf(state, work).confirmed) return { error: "conflict" };
    choicesOf(state).set(work.documentId, body.style);
    return { status: 200, body: styleOf(state, work) };
  },
  // LEKTA-IZVOZ-VERZIJE: the exact text of the current revision, without the faculty's formatting.
  // As the other ZIP files, the fake answers the headers without the bytes.
  "work.export-text.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    if (Object.keys(query).some((key) => key !== "versionId")) return { error: "invalid_input" };
    const asked = query.versionId === undefined ? work.revision : Number(query.versionId);
    if (work.revision < 1 || asked !== work.revision) return { error: "not_found" };
    const { textSha256 } = renderWorkText(
      Buffer.from(work.document, "base64").toString("utf8"),
      merlinHr.exportLabels,
      merlinHr.savedText,
    );
    return {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "cache-control": "private, no-store",
        "content-disposition": 'attachment; filename="rad-tekst.zip"',
        "x-text-sha256": textSha256,
      },
    };
  },
  // IZVOZ-ODT-SRV: the ODT of the same version, from the same snapshot as the DOCX.
  "work.export-odt.get": (asked) =>
    Object.keys(asked.query).some((key) => key !== "versionId")
      ? { error: "invalid_input" }
      : odtOf(asked, asked.query.versionId),
  // ED-POB-53-SRV: one chapter of the same work.
  "work.export-chapter.get": (asked) => {
    if (asked.query.format !== "docx" || asked.query.chapter === undefined)
      return { error: "invalid_input" };
    const file = docxOf(
      asked,
      asked.query.versionId,
      undefined,
      undefined,
      [],
      false,
      [],
      asked.query.chapter,
    );
    if (!("status" in file)) return file;
    return {
      ...file,
      headers: { ...file.headers, "content-disposition": 'attachment; filename="rad.docx"' },
    };
  },
  // ED-POB-129-SRV: the DOCX or ODT of the same work with the lists of captions.
  "work.export-with-all-lists.get": (asked) => {
    const query = new URLSearchParams(asked.query);
    const lists = captionListsOf(query);
    const uncited = query.has("uncited") ? uncitedOf(query) : undefined;
    if (lists === "invalid" || (uncited !== undefined && asked.query.format === "odt"))
      return { error: "invalid_input" };
    if (asked.query.format !== "docx") return odtOf(asked, asked.query.versionId, lists);
    const file = docxOf(asked, asked.query.versionId, uncited, undefined, lists);
    if (!("status" in file)) return file;
    return {
      ...file,
      headers: { ...file.headers, "content-disposition": 'attachment; filename="rad.docx"' },
    };
  },
  "work.export-with-lists.get": (asked) => {
    const query = new URLSearchParams(asked.query);
    const lists = captionListsOf(query);
    const uncited = query.has("uncited") ? uncitedOf(query) : undefined;
    if (
      lists === "invalid" ||
      lists.includes("appendices") ||
      (uncited !== undefined && asked.query.format === "odt")
    )
      return { error: "invalid_input" };
    if (asked.query.format !== "docx") return odtOf(asked, asked.query.versionId, lists);
    const file = docxOf(asked, asked.query.versionId, uncited, undefined, lists);
    if (!("status" in file)) return file;
    return {
      ...file,
      headers: { ...file.headers, "content-disposition": 'attachment; filename="rad.docx"' },
    };
  },
  // ED-POB-51-SRV: the DOCX with the abbreviations of the plan, which the owner alone reads.
  "work.export-with-abbreviations.get": (asked) => {
    const query = new URLSearchParams(asked.query);
    const lists = captionListsOf(query);
    const uncited = query.has("uncited") ? uncitedOf(query) : undefined;
    if (lists === "invalid" || lists.includes("appendices") || asked.query.format !== "docx")
      return { error: "invalid_input" };
    const plan = WORK_PLAN_HANDLERS["work.plan.get"]!(
      asked as unknown as Parameters<NonNullable<Handlers["work.plan.get"]>>[0],
    );
    const terms =
      "body" in plan ? (plan.body as { terms: (Abbreviation & { kind: string })[] }).terms : [];
    const file = docxOf(
      asked,
      asked.query.versionId,
      uncited,
      undefined,
      lists,
      false,
      terms.filter((t) => t.kind === "abbreviation"),
    );
    if (!("status" in file)) return file;
    return {
      ...file,
      headers: { ...file.headers, "content-disposition": 'attachment; filename="rad.docx"' },
    };
  },
  // SRV-V13-RUTA-IZVOZ: the .pptx of a slides work. A work that is not a slides work, another's
  // work and an unknown version are the same 404. The fake has no stored images and no local
  // converter: a slide that binds an image, and every PDF, are the 503 of a missing dependency.
  "work.export-slides.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null)
      return { error: "not_found" };
    if (
      Object.keys(query).some((key) => key !== "format" && key !== "versionId") ||
      (query.format !== "pptx" && query.format !== "pdf")
    )
      return { error: "invalid_input" };
    const asked = query.versionId === undefined ? work.revision : Number(query.versionId);
    if (work.revision < 1 || asked !== work.revision) return { error: "not_found" };
    const body = Buffer.from(work.document, "base64").toString("utf8");
    if (slidesBodyKind(body).kind === "not_slides") return { error: "not_found" };
    const exported = renderSlidesPptx({
      snapshot: Buffer.from(body, "utf8"),
      images: new Map(),
      labels: messagesHr.slidesExport,
    });
    if (exported.status !== "rendered" || query.format === "pdf") return { error: "unavailable" };
    return {
      status: 200,
      headers: {
        "cache-control": "private, no-store",
        "content-disposition": 'attachment; filename="rad.pptx"',
        "x-export-snapshot-sha256": exported.snapshotSha256,
      },
      body: new Blob([exported.bytes], { type: PPTX_TYPE }),
    };
  },
};
