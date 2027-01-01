// One comment of a work as an export prints it (ED-POB-58-SRV): only what the
// list of comments already shows to the person who asks for the file.
import type { TextAnchor } from "./anchor.ts";

export type WorkComment = {
  readonly threadId: string;
  readonly commentId: string;
  /** 1 for the opening comment of the thread; only that one says where the thread stands. */
  readonly position: number;
  readonly authorRole: "student" | "teacher";
  /** null once its writer deleted it. */
  readonly body: string | null;
  readonly resolved: boolean;
  /** An ISO instant; the start of the window the comment was written in, as the list shows it. */
  readonly createdWindow: string;
  /** The places of the thread in the text, its own first; none for a general comment. */
  readonly anchors: readonly TextAnchor[];
  /** A whole node, when the thread stands on one. */
  readonly node: { readonly nodeId: string; readonly quote: string } | null;
  /** The text a teacher suggests in place of the marked one; "" deletes it. */
  readonly suggestion: string | null;
};
