// Reconstruct the visible projection from the verified event itself. No link,
// display digest or list of blocks supplied outside the signed bytes is trusted.
import { createHash } from "node:crypto";

import type { EvidenceCommitInput } from "../database/index.ts";
import type { EvidenceSegment } from "../domain/index.ts";

type Link = NonNullable<EvidenceCommitInput["studioLinks"]>[number];
type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const stamp = /^Iz Studija · (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) · (blk_[0-9a-f]{32})$/u;
const empty = (v: unknown) =>
  record(v) && !v.content && ["paragraph", "heading", "codeBlock"].includes(String(v.type));

function markedText(node: Row): string | null {
  if (node.content === undefined) return "";
  if (!Array.isArray(node.content) || node.content.length !== 1) return null;
  const run: unknown = node.content[0];
  return record(run) &&
    run.type === "text" &&
    typeof run.text === "string" &&
    Array.isArray(run.marks) &&
    run.marks.length === 1 &&
    run.marks[0]?.type === "imported"
    ? run.text
    : null;
}

// Must agree with the reader's projection of the independently verified ZIP.
// Arrays of strings preserve order and avoid any object-key ordering dependency.
function project(nodes: unknown[]) {
  const blockIds: string[] = [],
    projectionHashes: string[] = [];
  let exportedAt = "";
  let rows: string[][] = [];
  const flush = () => {
    projectionHashes.push(createHash("sha256").update(JSON.stringify(rows)).digest("hex"));
    rows = [];
  };
  for (const [i, n] of nodes.entries()) {
    if (!record(n)) return null;
    if (n.type === "image") {
      if (
        n.source !== "Ductura Studio" ||
        typeof n.title !== "string" ||
        typeof n.attachmentSha256 !== "string" ||
        n.widthPercent !== 100 ||
        n.align !== "center" ||
        n.landscape !== false
      )
        return null;
      rows.push(["image", n.title, n.attachmentSha256]);
      continue;
    }
    const text = markedText(n);
    if (text === null) return null;
    if (n.type === "paragraph") {
      const match = stamp.exec(text);
      if (match) {
        const [, at, id] = match;
        if (
          !at ||
          !id ||
          (exportedAt && at !== exportedAt) ||
          !Number.isFinite(Date.parse(at)) ||
          new Date(at).toISOString() !== at
        )
          return null;
        if (blockIds.length) {
          if (!rows.length) return null;
          flush();
        } else if (i !== 0) return null;
        blockIds.push(id);
        exportedAt = at;
      } else if (!(i === nodes.length - 1 && !text && rows[0]?.[0] === "image"))
        rows.push(["p", text]);
    } else if (n.type === "heading" && record(n.attrs) && typeof n.attrs.level === "number")
      rows.push(["h" + String(n.attrs.level), text]);
    else if (n.type === "codeBlock" && record(n.attrs) && typeof n.attrs.caption === "string")
      rows.push(["code", n.attrs.caption, text]);
    else return null;
  }
  if (!rows.length || !blockIds.length || new Set(blockIds).size !== blockIds.length) return null;
  flush();
  return { blockIds, projectionHashes, exportedAt };
}

function insertion(steps: readonly Row[]) {
  let main: unknown[] | undefined;
  let anchor: number | undefined;
  let split = false,
    lifted = false;
  for (const step of steps) {
    if (step.stepType === "attr" && step.attr === "nodeId" && main) continue;
    if (step.stepType !== "replace" || typeof step.from !== "number") return null;
    if (main) {
      if (step.slice !== undefined) return null;
      if (anchor !== undefined && step.from === anchor && step.to === anchor + 3)
        anchor = undefined;
      else if (
        lifted &&
        step.to === step.from + 2 &&
        // The removed empty paragraph has different PM defaults in v4 and v5.
        (step.removedSha256 ===
          "4816c30b2bd2632cb50bc18cb0661dcb951358533a0be388d250479efab2d990" ||
          step.removedSha256 === "8f94e377ed8fb71547a292dcb41d0dd0433e5f3fdba025a34bcc8714ed205694")
      )
        lifted = false;
      else return null;
      continue;
    }
    if (step.from !== step.to || !record(step.slice) || !Array.isArray(step.slice.content))
      return null;
    const nodes: unknown[] = step.slice.content;
    const open = step.slice.openStart === 1 && step.slice.openEnd === 1;
    if (!open && (step.slice.openStart || step.slice.openEnd)) return null;
    if (step.structure) {
      if (split || !open || nodes.length !== 2 || !nodes.every(empty)) return null;
      split = true;
      continue;
    }
    const first = nodes[0];
    const splitAnchor = open && nodes.length === 2 && empty(first);
    const boundary = splitAnchor ? nodes[1] : first;
    if (
      (splitAnchor || nodes.length === 1) &&
      record(boundary) &&
      boundary.type === "codeBlock" &&
      Array.isArray(boundary.content) &&
      boundary.content.length === 1 &&
      boundary.content[0]?.text === " "
    ) {
      if (anchor !== undefined) return null;
      anchor = step.from + (splitAnchor ? 1 : 0);
      continue;
    }
    if (open && !empty(first)) return null;
    lifted = !open && empty(first);
    main = nodes.slice(open || lifted ? 1 : 0);
  }
  return main && anchor === undefined && !lifted ? project(main) : null;
}

export function studioLinksOf(segment: EvidenceSegment): Link[] | null {
  const result: Link[] = [];
  for (const event of segment.events) {
    if (event.source !== "import") continue;
    const format = segment.captureContext.transactionFormat;
    if (format !== "ductus-edit-steps-v4" && format !== "ductus-edit-steps-v5") return null;
    const projection = insertion(event.steps);
    if (!projection) return null;
    result.push({
      importId: event.importId,
      packageHash: event.importManifestSha256,
      ...projection,
    });
  }
  return result;
}
