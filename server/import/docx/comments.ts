// The comments of a DOCX as points the student can work through (ED-POB-36-SRV; the owner's
// decision of 31. 12. 2026): only the text of a comment and the place it stands at. The author,
// the initials and the date are never read, so they cannot reach an answer, a record or a log.
// The comments stay outside the content, the traces, `omitted` and the manifest. The file is not
// trusted: the number of comments and the length of every text are bounded, and a text is plain.
import {
  IMPORT_COMMENT_UNREAD,
  MAX_IMPORT_COMMENT_QUOTE,
  MAX_IMPORT_COMMENT_TEXT,
  MAX_IMPORT_COMMENTS,
} from "../../contracts/index.ts";
import { TextOutOfBounds } from "../../domain/index.ts";

import { cleanText, isW, readBlocks, W_NS, type Context } from "./convert.ts";
import type { DocxParts } from "./package.ts";
import { attributeOf, elementsOf, type XmlElement } from "./xml.ts";

const W14_NS = "http://schemas.microsoft.com/office/word/2010/wordml";
const W15_NS = "http://schemas.microsoft.com/office/word/2012/wordml";

/** The commented text is gathered up to here before it is cleaned and cut. */
const RAW_QUOTE = 4 * MAX_IMPORT_COMMENT_QUOTE;

/** Why a comment is only counted, in the order of the answer. */
export type ImportCommentUnread = (typeof IMPORT_COMMENT_UNREAD)[number];

export type ImportComment = {
  /** The block of the content the comment starts in; null when it stands in none. */
  readonly nodeId: string | null;
  /** The commented text; null when the comment has none. */
  readonly quote: string | null;
  readonly text: string;
  /** Whether the text or the quote was cut. */
  readonly shortened: boolean;
};
export type ImportComments = {
  readonly comments: ImportComment[];
  readonly unread: { readonly reason: ImportCommentUnread; readonly count: number }[];
};

export const NO_COMMENTS: ImportComments = { comments: [], unread: [] };

/** `text` within `max` code units, never cut inside a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max).trimEnd();
}

type Thread = { readonly parent: string | undefined; readonly done: boolean };

/** The replies and resolved comments, by the id of the last paragraph of a comment. */
function threadsOf(extended: XmlElement | null): Map<string, Thread> {
  const threads = new Map<string, Thread>();
  for (const item of extended === null ? [] : elementsOf(extended)) {
    if (item.ns !== W15_NS || item.local !== "commentEx") continue;
    const id = attributeOf(item, W15_NS, "paraId")?.toUpperCase();
    if (id === undefined || threads.has(id)) continue;
    threads.set(id, {
      parent: attributeOf(item, W15_NS, "paraIdParent")?.toUpperCase(),
      done: ["1", "true", "on"].includes(attributeOf(item, W15_NS, "done") ?? ""),
    });
  }
  return threads;
}

type Place = { nodeId: string | null; raw: string };

/** Follows the comments through the walk of the main part (convert.ts, convert-v4.ts). */
export type CommentTracker = {
  /** The start or end of a commented range, or the reference of a comment; others are ignored. */
  marker(element: XmlElement): void;
  /** Text of the content, in order. */
  typed(text: string): void;
  /** A block entered the content: the comments met since the last one stand in it. */
  placed(nodeId: string): void;
  /** For a table that is read again as paragraphs. */
  save(): () => void;
  result(): ImportComments;
};

/** What `read` gives, or null for a text no block of the content would take either. */
function readable(read: () => string): string | null {
  try {
    return read();
  } catch (thrown) {
    if (thrown instanceof TextOutOfBounds) return null;
    throw thrown;
  }
}

/** The plain text of a comment. Its own walk: nothing of it enters the counts or the traces. */
function textOf(comment: XmlElement): string {
  const context: Context = {
    styles: new Map(),
    fields: { open: undefined },
    traces: { insertion: 0, deletion: 0 },
    blocks: [],
    uuid: undefined,
  };
  readBlocks(comment, context);
  return context.blocks
    .map((block) =>
      "children" in block
        ? block.children
            .map((node) => (node.type === "text" ? node.text : ""))
            .join("")
            .trim()
        : "",
    )
    .filter((text) => text !== "")
    .join("\n");
}

export function commentsOf({
  comments: part,
  commentsExtended: extended = null,
}: Pick<DocxParts, "comments" | "commentsExtended">): CommentTracker {
  const unread = new Map<ImportCommentUnread, number>();
  const skip = (reason: ImportCommentUnread) => unread.set(reason, (unread.get(reason) ?? 0) + 1);
  const all =
    part !== null && isW(part, "comments")
      ? elementsOf(part).filter((element) => isW(element, "comment"))
      : [];
  const paraIds = all.map((comment) => {
    const last = elementsOf(comment).findLast((element) => isW(element, "p"));
    return last === undefined ? undefined : attributeOf(last, W14_NS, "paraId")?.toUpperCase();
  });
  const known = new Set(paraIds);
  const threads = threadsOf(extended);
  /** The text of every comment that can be a point, by its id in the file. */
  const texts = new Map<string, { text: string; shortened: boolean }>();
  for (const [index, comment] of all.entries()) {
    const paraId = paraIds[index];
    const thread = paraId === undefined ? undefined : threads.get(paraId);
    if (thread?.parent !== undefined && known.has(thread.parent)) skip("reply");
    else if (thread?.done === true) skip("resolved");
    else {
      const whole = readable(() => textOf(comment));
      if (whole === null) {
        skip("limit");
        continue;
      }
      const text = cut(whole, MAX_IMPORT_COMMENT_TEXT);
      // Two comments under one id cannot be told apart in the text, so each keeps its own place.
      const id = attributeOf(comment, W_NS, "id") ?? "";
      const key = id === "" || texts.has(id) ? `#${index}` : id;
      if (text === "") skip("empty");
      else texts.set(key, { text, shortened: text !== whole });
    }
  }

  /** The comments met in the text, in order; no more than the answer lists are followed. */
  let places = new Map<string, Place>();
  let open = new Set<string>();
  let waiting: string[] = [];
  const meet = (id: string): void => {
    places.set(id, { nodeId: null, raw: "" });
    waiting.push(id);
  };
  return {
    marker(element) {
      const start = isW(element, "commentRangeStart");
      const end = isW(element, "commentRangeEnd");
      if (!start && !end && !isW(element, "commentReference")) return;
      const id = attributeOf(element, W_NS, "id") ?? "";
      if (end) open.delete(id);
      else if (texts.has(id) && !places.has(id) && places.size < MAX_IMPORT_COMMENTS) {
        meet(id);
        if (start) open.add(id);
      }
    },
    typed(text) {
      if (text === "") return;
      for (const id of open) {
        const place = places.get(id)!;
        place.raw += text.slice(0, RAW_QUOTE - place.raw.length);
        if (place.raw.length >= RAW_QUOTE) open.delete(id);
      }
    },
    placed(nodeId) {
      for (const id of waiting) places.get(id)!.nodeId = nodeId;
      waiting = [];
    },
    save() {
      const saved = {
        places: new Map([...places].map(([id, place]) => [id, { ...place }] as const)),
        open: new Set(open),
        waiting: [...waiting],
      };
      return () => ({ places, open, waiting } = saved);
    },
    result() {
      const comments: ImportComment[] = [];
      const add = (id: string, place?: Place): void => {
        const { text, shortened } = texts.get(id)!;
        const whole = (readable(() => cleanText(place?.raw ?? "")) ?? "")
          .replace(/ {2,}/gu, " ")
          .trim();
        const quote = cut(whole, MAX_IMPORT_COMMENT_QUOTE);
        comments.push({
          nodeId: place?.nodeId ?? null,
          quote: quote === "" ? null : quote,
          text,
          shortened: shortened || quote !== whole || (place?.raw.length ?? 0) >= RAW_QUOTE,
        });
      };
      for (const [id, place] of places) add(id, place);
      // A comment of a header, a footer or a footnote stands in no block: it comes last.
      for (const id of texts.keys()) {
        if (comments.length >= MAX_IMPORT_COMMENTS) break;
        if (!places.has(id)) add(id);
      }
      const left = texts.size - comments.length;
      const counts = new Map(unread);
      if (left > 0) counts.set("limit", (counts.get("limit") ?? 0) + left);
      return {
        comments,
        unread: IMPORT_COMMENT_UNREAD.filter((reason) => counts.has(reason)).map((reason) => ({
          reason,
          count: counts.get(reason)!,
        })),
      };
    },
  };
}
