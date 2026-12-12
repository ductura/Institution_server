import { randomUUID } from "node:crypto";

import type { Handlers } from "./server.ts";
import { sourceKey } from "./source-notebook-routes.ts";

// SRV-PDF-CITAC: the student's annotations on the PDF of a source, only for
// the student of the work; the same rules as the database (page order, at most
// 500 per source, the range whole and in order, page and marked text set).
type Annotation = {
  id: string;
  page: number;
  paragraph: number | null;
  textStart: number | null;
  textEnd: number | null;
  quote: string;
  note: string | null;
};
const rangeOk = (a: Annotation) =>
  (a.textStart === null) === (a.textEnd === null) &&
  (a.textStart === null || a.textStart < (a.textEnd as number));

export const SOURCE_ANNOTATION_HANDLERS = {
  "work.source-annotations.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const key = sourceKey(state, account, params.id, params.sourceId);
    if (key === undefined) return { error: "not_found" };
    const annotations = (state.sourceAnnotations.get(key) ?? []).toSorted(
      (a, b) => a.page - b.page || (a.textStart ?? Infinity) - (b.textStart ?? Infinity),
    );
    return { status: 200, body: { annotations } };
  },
  "work.source-annotations.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const key = sourceKey(state, account, params.id, params.sourceId);
    if (key === undefined) return { error: "not_found" };
    const annotations = state.sourceAnnotations.get(key) ?? [];
    const created: Annotation = {
      id: randomUUID(),
      page: body.page,
      paragraph: body.paragraph ?? null,
      textStart: body.textStart ?? null,
      textEnd: body.textEnd ?? null,
      quote: body.quote,
      note: body.note ?? null,
    };
    if (annotations.length >= 500 || !rangeOk(created)) return { error: "invalid_input" };
    state.sourceAnnotations.set(key, [...annotations, created]);
    return { status: 201, body: created };
  },
  "work.source-annotations.patch": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const key = sourceKey(state, account, params.id, params.sourceId);
    if (key === undefined) return { error: "not_found" };
    const annotations = state.sourceAnnotations.get(key) ?? [];
    const { annotationId, ...fields } = body;
    // As the production check: a change names both ends of the range or none.
    if ("textStart" in fields !== "textEnd" in fields) return { error: "invalid_input" };
    const index = annotations.findIndex((a) => a.id === annotationId);
    const previous = annotations[index];
    if (previous === undefined) return { error: "not_found" };
    const updated: Annotation = { ...previous, ...fields };
    if (Object.keys(fields).length === 0 || !rangeOk(updated)) return { error: "invalid_input" };
    annotations[index] = updated;
    return { status: 200, body: updated };
  },
  "work.source-annotations.delete": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    const key = sourceKey(state, account, params.id, params.sourceId);
    if (key === undefined) return { error: "not_found" };
    const annotations = state.sourceAnnotations.get(key) ?? [];
    const remaining = annotations.filter((a) => a.id !== query.annotationId);
    if (remaining.length === annotations.length) return { error: "not_found" };
    state.sourceAnnotations.set(key, remaining);
    return { status: 204 };
  },
} satisfies Partial<Handlers>;
