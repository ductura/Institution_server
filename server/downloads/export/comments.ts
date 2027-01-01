// ED-POB-58-SRV: where the comments of a work stand in an export. Pure: takes the
// model of the document and gives the same model with the edges of the comments in
// its runs, and the comments themselves in the order of the file.
import {
  resolveTextAnchor,
  type RichDocument,
  type TextAnchor,
  type WorkComment,
} from "../../domain/index.ts";
import type { ExportBlock, ExportModel, ExportRun } from "./model.ts";

/** Words printed inside a comment; the caller takes them from the message catalogue. */
export type CommentLabels = {
  readonly student: string;
  readonly teacher: string;
  /** In place of the text of a deleted comment others have answered. */
  readonly deleted: string;
  /** Before the text a comment is about, when the file cannot mark exactly that text. */
  readonly about: string;
  readonly suggestion: string;
  readonly suggestedDeletion: string;
};

export type CommentsInput = {
  readonly list: readonly WorkComment[];
  readonly labels: CommentLabels;
};

/** One comment of the file; its place in the list is its id. */
export type PrintedComment = {
  readonly author: string;
  /** An ISO instant. */
  readonly at: string;
  readonly lines: readonly string[];
  /** The id of the comment this one answers. */
  readonly parent?: number;
  readonly done: boolean;
};

export type PlacedComments = {
  readonly list: readonly PrintedComment[];
  /** The comments on the whole work, and those whose place is gone with its node. */
  readonly onWork: readonly number[];
};

type Mark = { readonly start: number; readonly end: number; readonly ids: readonly number[] };
type Child = { readonly type: string; readonly text?: string };
/** A paragraph that can hold marks: a block, or one paragraph of a box. */
type Line = { readonly block: number; readonly inBox?: number; readonly children: Child[] };
type Spot = { readonly block: number; readonly item?: number; readonly line?: Line };

const textOf = (children: readonly Child[]): string =>
  children.map((child) => (child.type === "text" ? (child.text ?? "") : "")).join("");

/** Every node a comment may name, by its id in lower case. */
function spotsOf(model: ExportModel, document: RichDocument): Map<string, Spot> {
  const spots = new Map<string, Spot>();
  const order = new Map(model.blocks.map((block, index) => [block, index]));
  for (const node of document.nodes) {
    const place = model.places?.get(node.id.toLowerCase());
    const block = place && order.get(place.block);
    // A page break and a rule print nothing a comment could stand on.
    if (block === undefined || node.type === "pageBreak" || node.type === "horizontalRule")
      continue;
    const prose = "children" in node && node.type !== "box" && node.type !== "codeBlock";
    spots.set(node.id.toLowerCase(), {
      block,
      ...(place?.item === undefined ? {} : { item: place.item }),
      ...(prose ? { line: { block, children: node.children as Child[] } } : {}),
    });
    if (node.type !== "box") continue;
    for (const [inBox, child] of node.children.entries())
      spots.set(child.id.toLowerCase(), {
        block,
        line: { block, inBox, children: child.children as Child[] },
      });
  }
  return spots;
}

const edge = (at: "start" | "end", ids: readonly number[]): ExportRun => ({
  text: "",
  bold: false,
  italic: false,
  superscript: false,
  subscript: false,
  comments: { at, ids },
});

/**
 * The runs of a paragraph with the edges of its comments; `runs` has one run for each child. A run
 * of text is cut where a comment begins or ends, so the file marks exactly the quoted text.
 */
function markedRuns(
  runs: readonly ExportRun[],
  children: readonly Child[],
  marks: readonly Mark[],
): ExportRun[] {
  const out: ExportRun[] = [];
  const at = (kind: "start" | "end", offset: number) => {
    const ids = marks.filter((mark) => mark[kind] === offset).flatMap((mark) => mark.ids);
    if (ids.length > 0) out.push(edge(kind, ids));
  };
  const offsets = [...new Set(marks.flatMap(({ start, end }) => [start, end]))].sort(
    (a, b) => a - b,
  );
  let from = 0;
  for (const [index, run] of runs.entries()) {
    const child = children[index]!;
    const text = child.type === "text" ? (child.text ?? "") : "";
    if (text === "") {
      out.push(run);
      continue;
    }
    const cuts = offsets.filter((offset) => offset > from && offset < from + text.length);
    let begin = from;
    for (const end of [...cuts, from + text.length]) {
      at("start", begin);
      out.push({ ...run, text: text.slice(begin - from, end - from) });
      at("end", end);
      begin = end;
    }
    from += text.length;
  }
  return out;
}

function threadsOf(list: readonly WorkComment[]): WorkComment[][] {
  const threads = new Map<string, WorkComment[]>();
  for (const comment of list) {
    const thread = threads.get(comment.threadId);
    if (thread) thread.push(comment);
    else threads.set(comment.threadId, [comment]);
  }
  return [...threads.values()].map((thread) => thread.sort((a, b) => a.position - b.position));
}

const linesOf = (text: string): string[] => text.split(/\r\n|\r|\n/u);

/** `document` is the one `model` was built from. */
export function placeComments(
  model: ExportModel,
  document: RichDocument,
  { list, labels }: CommentsInput,
): ExportModel & { readonly comments: PlacedComments } {
  const spots = spotsOf(model, document);
  const printed: PrintedComment[] = [];
  const marks = new Map<Line["children"], { line: Line; marks: Mark[] }>();
  const onBlocks = new Map<Spot, number[]>();
  const onWork: number[] = [];

  /** Gives the thread (or a copy of its opening) its ids and its edges at one place. */
  const print = (
    comments: readonly WorkComment[],
    place: { readonly anchor?: TextAnchor; readonly node?: NonNullable<WorkComment["node"]> },
  ) => {
    const { anchor, node } = place;
    const spot = spots.get((anchor?.nodeId ?? node?.nodeId ?? "").toLowerCase());
    const found =
      anchor && spot?.line
        ? resolveTextAnchor(anchor, anchor.nodeId, textOf(spot.line.children))
        : undefined;
    const range = found?.status === "exact" || found?.status === "moved" ? found : undefined;
    const lost = range ? undefined : (anchor?.quote ?? (spot ? undefined : node?.quote));
    const first = printed.length;
    for (const [index, comment] of comments.entries()) {
      const { body, suggestion } = comment;
      printed.push({
        author: labels[comment.authorRole],
        at: comment.createdWindow,
        lines: [
          ...(index === 0 && lost ? linesOf(`${labels.about} ${lost}`) : []),
          ...linesOf(body ?? labels.deleted),
          ...(body === null || suggestion === null
            ? []
            : suggestion === ""
              ? [labels.suggestedDeletion]
              : linesOf(`${labels.suggestion} ${suggestion}`)),
        ],
        ...(index > 0 ? { parent: first } : {}),
        done: comments[0]!.resolved,
      });
    }
    const ids = comments.map((_, index) => first + index);
    if (range && spot?.line) {
      const { line } = spot;
      const entry = marks.get(line.children) ?? { line, marks: [] };
      entry.marks.push({ start: range.start, end: range.end, ids });
      marks.set(line.children, entry);
    } else if (spot) onBlocks.set(spot, [...(onBlocks.get(spot) ?? []), ...ids]);
    else onWork.push(...ids);
  };

  for (const thread of threadsOf(list)) {
    const opening = thread[0]!;
    const replies = thread.slice(1).filter((comment) => comment.body !== null);
    if (opening.body === null && replies.length === 0) continue;
    const [own, ...further] = opening.anchors;
    print([opening, ...replies], {
      ...(own ? { anchor: own } : {}),
      ...(opening.node ? { node: opening.node } : {}),
    });
    // The further places of one comment: the comment again, without its answers.
    if (opening.body !== null) for (const anchor of further) print([opening], { anchor });
  }

  const blocks = [...model.blocks];
  for (const { line, marks: own } of marks.values()) {
    const block = blocks[line.block]!;
    if (line.inBox !== undefined && block.kind === "box") {
      blocks[line.block] = {
        ...block,
        paragraphs: block.paragraphs.map((runs, index) =>
          index === line.inBox ? markedRuns(runs, line.children, own) : runs,
        ),
      };
    } else if ("runs" in block)
      blocks[line.block] = {
        ...block,
        runs: markedRuns(block.runs, line.children, own),
      } as ExportBlock;
  }
  for (const [{ block: at, item }, ids] of onBlocks) {
    const block = blocks[at]!;
    const on = <T extends ExportBlock>(one: T): T => ({
      ...one,
      comments: [...(one.comments ?? []), ...ids],
    });
    blocks[at] =
      block.kind === "imageGroup"
        ? { ...block, items: block.items.map((one, index) => (index === item ? on(one) : one)) }
        : on(block);
  }
  return { ...model, blocks, comments: { list: printed, onWork } };
}
