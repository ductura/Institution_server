// A JSON body PostgreSQL could not store (ARH-S9c): a NUL character or half of
// a surrogate pair in any string or key, or a day the calendar does not have.
// The contract's schema lets these through, so without this check only the
// database would find them and the answer would be 503 "try again". The check
// runs once, where the body is read (mutation-request.ts), for the route the
// router chose; it never changes the bytes.
import type { IncomingMessage } from "node:http";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import type { RouteContract } from "../contracts/index.ts";

import { parseJson } from "./request-json.ts";

/**
 * List files whose reader judges every row by itself: one bad character rules
 * out its row, never the whole file. Routes that take evidence, a submission or
 * the document itself are outside without being named, because their contract
 * has its own refusal (`invalid`, `invalid_document`) instead of invalid_input.
 */
export const ROW_JUDGED_IMPORTS: ReadonlySet<string> = new Set([
  "institution.roster-imports.post",
  "institution.teacher-imports.post",
  "student.work-source-entries.import.post",
  "student.work-source-records.import.post",
  "student.work-sources.import.post",
]);

/** Routes that refuse these characters themselves, with a 422 code that names the field. */
const NAMES_THE_FIELD: ReadonlySet<string> = new Set(["me.pins.put"]);

const contracts = new WeakMap<IncomingMessage, RouteContract>();

/** The router names the route of a request before its handler reads the body. */
export function rememberContract(request: IncomingMessage, contract: RouteContract): void {
  contracts.set(request, contract);
}

/** Whether the body of this route is checked: JSON, with 422 invalid_input in the contract. */
export function checksStorableBody(contract: RouteContract): boolean {
  const { body, contentType } = contract.request;
  return (
    body !== undefined &&
    (contentType ?? "application/json") === "application/json" &&
    !ROW_JUDGED_IMPORTS.has(contract.id) &&
    !NAMES_THE_FIELD.has(contract.id) &&
    contract.errors.some(({ status, code }) => status === 422 && code === "invalid_input")
  );
}

/** Whether the read body goes on to the handler. Broken JSON does: the handler answers 400. */
export function storableBody(request: IncomingMessage, bytes: Uint8Array): boolean {
  const contract = contracts.get(request);
  if (contract === undefined || !checksStorableBody(contract)) return true;
  const schema = contract.request.body as TSchema;
  const dated = hasDates(schema);
  if (!dated && !mayHideCharacter(bytes)) return true;
  const json = parseJson(bytes);
  if (!json.ok) return true;
  return storableText(json.value) && (!dated || realDates(schema, json.value));
}

// Raw NUL is no JSON and raw half a pair is no UTF-8, so only an escape
// (\u00.. or \ud...) can hide one; most bodies are never parsed twice.
const ESCAPE = /\\u(?:0000|[dD][89a-fA-F])/u;
function mayHideCharacter(bytes: Uint8Array): boolean {
  return ESCAPE.test(
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1"),
  );
}

// With the u flag a whole pair is one character, so only a lone half matches.
const HALF_PAIR = /\p{Surrogate}/u;

/** No NUL and no half of a surrogate pair in any string or key, at any depth. */
export function storableText(value: unknown): boolean {
  // A stack, not recursion: the depth of the body is the caller's choice.
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next === "string") {
      if (next.includes("\u0000") || HALF_PAIR.test(next)) return false;
    } else if (typeof next === "object" && next !== null) {
      for (const [key, inner] of Object.entries(next)) pending.push(key, inner);
    }
  }
  return true;
}

const DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):?(\d{2}))?)?$/u;

/** A day of the calendar in the years 0001 to 9999, with a time of day and an offset that exist. */
export function isRealDate(text: string): boolean {
  const parts = DATE.exec(text);
  if (parts === null) return false;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0, offset = 0, rest = 0] =
    parts.slice(1).map((part) => Number(part ?? 0));
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  return day <= days && hour < 24 && minute < 60 && second < 60 && offset < 16 && rest < 60;
}

const DATE_SAMPLES = ["", "T10:20:00", "T10:20", "T10:20:00Z", "T10:20Z", "T10:20:00.000Z"]
  .concat(["T10:00:00+01:00", "T10:20:00.000+01:00", "T10:20+01:00"])
  .map((time) => `2027-03-04${time}`);
const isDatePattern = new Map<string, boolean>();

/** A pattern is a date's when it takes some form of a date and no ordinary text. */
function takesDates(pattern: string): boolean {
  const known = isDatePattern.get(pattern);
  if (known !== undefined) return known;
  const re = new RegExp(pattern, "u");
  const dates =
    DATE_SAMPLES.some((s) => re.test(s)) && !["a", "Ana-1", "12345678"].some((s) => re.test(s));
  isDatePattern.set(pattern, dates);
  return dates;
}

type Node = {
  readonly pattern?: string;
  readonly anyOf?: readonly TSchema[];
  readonly allOf?: readonly TSchema[];
  readonly items?: TSchema | readonly TSchema[];
  readonly properties?: Readonly<Record<string, TSchema>>;
  readonly patternProperties?: Readonly<Record<string, TSchema>>;
};

const childrenOf = (node: Node): readonly TSchema[] => [
  ...(node.anyOf ?? []),
  ...(node.allOf ?? []),
  ...(node.items === undefined ? [] : [node.items].flat()),
  ...Object.values(node.properties ?? {}),
  ...Object.values(node.patternProperties ?? {}),
];

const dated = new WeakMap<TSchema, boolean>();
/** Whether the schema has a date anywhere; most have none and cost nothing. */
export function hasDates(schema: TSchema): boolean {
  const known = dated.get(schema);
  if (known !== undefined) return known;
  const node = schema as Node;
  const found =
    (node.pattern !== undefined && takesDates(node.pattern)) || childrenOf(node).some(hasDates);
  dated.set(schema, found);
  return found;
}

/**
 * Whether every date field of the schema holds a real date. A value of another
 * shape is left to the handler, which checks the whole schema and answers 422.
 */
export function realDates(schema: TSchema, value: unknown): boolean {
  if (!hasDates(schema)) return true;
  const node = schema as Node;
  if (typeof value === "string" && node.pattern !== undefined && takesDates(node.pattern)) {
    return !new RegExp(node.pattern, "u").test(value) || isRealDate(value);
  }
  if (node.anyOf !== undefined) {
    const fitting = node.anyOf.filter((variant) => Value.Check(variant, value));
    return fitting.length === 0 || fitting.some((variant) => realDates(variant, value));
  }
  if (node.allOf !== undefined) return node.allOf.every((part) => realDates(part, value));
  if (Array.isArray(value)) {
    const { items } = node;
    if (items === undefined) return true;
    return value.every((item, i) => {
      const inner = Array.isArray(items) ? (items as readonly TSchema[])[i] : (items as TSchema);
      return inner === undefined || realDates(inner, item);
    });
  }
  if (typeof value !== "object" || value === null) return true;
  return Object.entries(value).every(([key, inner]) => {
    const own = Object.hasOwn(node.properties ?? {}, key) ? node.properties?.[key] : undefined;
    const field = own ?? Object.values(node.patternProperties ?? {})[0];
    return field === undefined || realDates(field, inner);
  });
}
