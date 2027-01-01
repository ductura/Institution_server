// The comments of a DOCX in the answer of an import (ED-POB-36-SRV): bounds shared by the contract
// and the reader (server/import/docx/comments.ts). They are outside every manifest.

/** The most comments one answer lists; the rest are counted. */
export const MAX_IMPORT_COMMENTS = 200;
/** The longest text of a comment and the longest commented text, in UTF-16 code units. */
export const MAX_IMPORT_COMMENT_TEXT = 2000;
export const MAX_IMPORT_COMMENT_QUOTE = 300;
/** Why a comment is only counted, in the order of the answer. */
export const IMPORT_COMMENT_UNREAD = ["empty", "limit", "reply", "resolved"] as const;
