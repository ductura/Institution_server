// @ductura/contracts (U10, DAN-742): the generated contract of /api/v1 for the
// clients (preloader, web). Re-exported, not copied: scripts/generate-contracts.ts
// writes it and server/contracts keeps generated = committed. Published as data:
// the work id vectors (vectors/work-id.json, DAN-942) and the error catalogue
// with SHARED_ERRORS (errors/catalog.json, DAN-928); the route vectors and the fake server are test code in
// @ductura/test-fakes. The API version is info.version of openapi/v1.json.
// The editor ports below (LM-E4-SRV) are the one part written here; their wire shapes come from Operations.
import type { OperationId, Operations } from "../../server/contracts/generated/index.ts";

export * from "../../server/contracts/generated/index.ts";

/** The answer body of an operation, read only: the contract is the one source of these shapes. */
type EditorAnswer<Id extends OperationId> = EditorReadonly<Operations[Id]["success"]["body"]>;
type EditorReadonly<T> = T extends readonly (infer Item)[]
  ? readonly EditorReadonly<Item>[]
  : T extends object
    ? { readonly [Key in keyof T]: EditorReadonly<T[Key]> }
    : T;

/**
 * The editor's six ports (LEKTA-MOTOR.md, E4) and the operations the institution's adapter of each may call.
 * The standalone editor has no session and calls none of them.
 */
export const EDITOR_PORT_OPERATIONS = {
  saving: [
    "evidence.open.post",
    "evidence.commit.post",
    "evidence.commit-four.post",
    "evidence.commit-paste.post",
    "evidence.commit-import.post",
    "work.restore.post",
  ],
  rules: ["student.assignment-format-rules.get"],
  // The checks themselves are Lekta's and run on the device; these two only give the saved .docx.
  checks: ["work.versions.get", "work.export.get"],
  sources: ["sources.lookup.post", "sources.search.post", "citations.verify-existence.get"],
  assistant: [
    "student.assistant-request.post",
    "student.assistant-conversation.get",
    "student.assistant-conversations.get",
    "student.assignment-assistant.get",
    "student.assignment-assistant-requests.get",
    "work.ai-transfer.post",
  ],
  signIn: ["profile.me.get", "auth.login.get", "auth.logout.post"],
} as const satisfies Readonly<Record<string, readonly OperationId[]>>;

export type EditorPortName = keyof typeof EDITOR_PORT_OPERATIONS;

// Saving.

/** Whether there is a network, and a call on each change; every listener returns its own removal. */
export type EditorNetworkSignal = {
  online(): boolean;
  onOnline(listener: () => void): () => void;
  onOffline?(listener: () => void): () => void;
};

/**
 * Saving at the institution: the device journal first, then the evidence on the server. `Opening`, `Work`,
 * `Verified` and `Runner` are the editor's own types (its journal, replay and drain), never copied here.
 */
export type EditorEvidencePort<Journal, Opening, Work, Verified, Runner> = {
  readonly journal: Journal;
  readonly documentId: string;
  readonly network: EditorNetworkSignal;
  open: () => Promise<Opening>;
  createRunner: (work: Work, verified?: Verified) => Runner;
  /** Calls back once the server confirms that a submission closed the work. */
  watchSubmission?: (onClosed: () => void) => () => void;
  /** `final`: the server will never take this label; `retry`: ask again later. */
  recordRestore?: (
    fromRevision: number,
    revision: number,
  ) => Promise<"recorded" | "retry" | "final">;
};

export type EditorWorkFile = {
  readonly name: string;
  readonly format: "ductura" | "docx";
  readonly bytes: Uint8Array;
};

/**
 * Saving without an institution: the device journal and a file. No outcome here is a receipt or a revision, so a
 * file is never shown as evidence or as synced with the server.
 */
export type EditorFilePort<Journal> = {
  readonly journal: Journal;
  saveFile: (
    file: EditorWorkFile,
  ) => Promise<
    | { readonly kind: "savedToFile"; readonly at: string }
    | { readonly kind: "cancelled" | "failed" }
  >;
  openFile: () => Promise<
    | { readonly kind: "opened"; readonly file: EditorWorkFile }
    | { readonly kind: "cancelled" | "failed" }
  >;
};

// Rules.

type EditorFormatRulesAnswer = EditorAnswer<"student.assignment-format-rules.get">;
export type EditorAssignmentRules = Omit<EditorFormatRulesAnswer, "facultyRules">;
/** One Lekta rule package; `unverified` is a recommendation and is shown as one, never as a confirmed rule. */
export type EditorFacultyRules = NonNullable<EditorFormatRulesAnswer["facultyRules"]>;

/** The institution's rules of one assignment. `faculty: null` means not available, never "no rules". */
export type EditorAssignmentRulesPort = (assignmentId: string) => Promise<
  | {
      readonly kind: "ready";
      readonly rules: EditorAssignmentRules;
      readonly faculty: EditorFacultyRules | null;
    }
  | { readonly kind: "signIn" | "notFound" | "unavailable" }
>;

/** The rules of one Lekta profile from its published package; there is no assignment, so `rules` is null. */
export type EditorPackageRulesPort = (
  profileId: string,
) => Promise<
  | { readonly kind: "ready"; readonly rules: null; readonly faculty: EditorFacultyRules }
  | { readonly kind: "notFound" | "unavailable" }
>;

// Checks.

/**
 * Lekta, on the device in every shell. `Report` is Lekta's own report type and `Docx` the file it reads: a check,
 * a rule or a finding is never defined here (Lekta is upstream).
 */
export type EditorChecksPort<Report, Docx> = {
  profiles: () => readonly { readonly id: string }[];
  analyze: (
    file: Docx,
    profileId: string,
    onProgress: (percent: number, text: string) => void,
    current?: () => boolean,
  ) => Promise<Report>;
  cancel: () => boolean;
  /** Whether a rejection of `analyze` is a stopped run, not a failure. */
  cancelled: (error: unknown) => boolean;
};

// Sources.

export type EditorSourceIdentifier = {
  readonly kind: Operations["sources.lookup.post"]["body"]["kind"];
  readonly value: string;
};
/** A catalogue's record, as `sources.lookup.post` and `sources.search.post` answer it. */
export type EditorCatalogueSource = NonNullable<EditorAnswer<"sources.lookup.post">["source"]>;
type EditorExistenceFields = Operations["citations.verify-existence.get"]["query"];
/** A source's own fields. The title is required: a DOI alone goes to `lookup`. */
export type EditorExistenceQuery = EditorReadonly<
  EditorExistenceFields & Required<Pick<EditorExistenceFields, "title">>
>;
/** What a catalogue says about one source; `unavailable` is "not checked", never "does not exist". */
export type EditorExistenceRead =
  | ({ readonly kind: "answer" } & Pick<
      EditorAnswer<"citations.verify-existence.get">,
      "verdict" | "matchedTitle" | "retraction"
    >)
  | { readonly kind: "signedOut" | "unavailable" };

/**
 * Catalogue lookups. Only an identifier, a typed query or one source's own fields leave the device, never the text
 * of the work. `lookup` and `search` reject when the catalogue cannot be asked, so that is never an empty result.
 */
export type EditorSourcesPort<Draft = EditorCatalogueSource> = {
  lookup: (
    identifier: EditorSourceIdentifier,
  ) => Promise<
    { readonly status: "found"; readonly draft: Draft } | { readonly status: "not_found" }
  >;
  search: (query: string) => Promise<readonly { readonly draft: Draft; readonly doi?: string }[]>;
  existence: (query: EditorExistenceQuery) => Promise<EditorExistenceRead>;
};

// Assistant.

export type EditorAssistantQuestion<Purpose extends string = string> = {
  /** The assignment at the institution, the local work without one. */
  readonly assignmentId: string;
  readonly conversationId: string | null;
  readonly purposeKey: Purpose;
  readonly paragraph: string;
};
export type EditorAssistantOutcome =
  | { readonly kind: "answered"; readonly conversationId: string }
  /** Settled without an answer: a retry needs a new key. */
  | {
      readonly kind: "failed" | "busy" | "purpose" | "forbidden" | "disabled" | "limit";
      readonly conversationId: string | null;
    }
  /** Nothing is known to have happened (`unavailable`): a retry repeats the same key. */
  | { readonly kind: "unavailable" | "signedOut" };
export type EditorAssistantMessage = {
  readonly id?: string;
  readonly seq: number;
  readonly role: "you" | "assistant";
  readonly text: string;
  readonly at: string;
};
type EditorAssistantRefusal = { readonly kind: "signedOut" | "notFound" | "unavailable" };

/**
 * Asking the Asistent and reading back what was recorded. `key` is the idempotency key of one question. A
 * provider's own key (standalone) stays inside the adapter: no member of this port takes or returns it.
 */
export type EditorAssistantPort<Purpose extends string = string> = {
  ask(input: EditorAssistantQuestion<Purpose>, key: string): Promise<EditorAssistantOutcome>;
  read(
    conversationId: string,
  ): Promise<
    | { readonly kind: "ok"; readonly messages: readonly EditorAssistantMessage[] }
    | { readonly kind: "signedOut" | "unavailable" }
  >;
  availability(
    assignmentId: string,
  ): Promise<{ readonly kind: "ok"; readonly enabled: boolean } | EditorAssistantRefusal>;
  /** Today's requests; `limit: null` is no limit. */
  remaining(
    assignmentId: string,
  ): Promise<
    | { readonly kind: "ok"; readonly limit: number | null; readonly used: number }
    | EditorAssistantRefusal
  >;
  conversations(assignmentId: string): Promise<
    | {
        readonly kind: "ok";
        readonly conversations: readonly { readonly id: string; readonly purposeKey: string }[];
      }
    | EditorAssistantRefusal
  >;
};

/** Records that a part of an answer goes into the work; null when the server did not record it. */
export type EditorRecordTransfer = (
  responseId: string,
  text: string,
) => Promise<Pick<
  EditorAnswer<"work.ai-transfer.post">,
  "aiTransferId" | "aiTransferSha256"
> | null>;

// Sign-in.

/** The institution's session, made only by AAI@EduHr (D-09); this port reads it and never makes one. */
export type EditorAaiSessionPort = {
  readonly kind: "aai";
  read: () => Promise<
    | {
        readonly kind: "scope";
        /** `journalScope` and `sessionTag` of `profile.me.get`. */
        readonly scope: string;
        readonly session: { readonly tag: string };
      }
    | { readonly kind: "signedOut" | "noScope" }
    | { readonly kind: "unavailable"; readonly offline?: true }
  >;
};
/**
 * No sign-in at all: a name of the journal on this device, not an account. It takes no credentials and opens no
 * route. The prefix keeps it apart from every person's `journalScope`, which is 64 hexadecimal characters.
 */
export type EditorLocalProfile = { readonly kind: "none"; readonly scope: `local:${string}` };

// The two shells. Evidence, transfers and the session belong to the institution alone, so a standalone editor that
// claims any of them, or an institution editor without a session, does not compile.

/** The types the editor and Lekta own, given by the client that builds the ports. */
export type EditorPortTypes = {
  journal: unknown;
  opening: unknown;
  work: unknown;
  verified: unknown;
  runner: unknown;
  report: unknown;
  docx: unknown;
  draft: unknown;
  purpose: string;
};

export type InstitutionEditorPorts<T extends EditorPortTypes = EditorPortTypes> = {
  readonly shell: "institution";
  readonly saving: EditorEvidencePort<
    T["journal"],
    T["opening"],
    T["work"],
    T["verified"],
    T["runner"]
  >;
  readonly rules: EditorAssignmentRulesPort;
  readonly checks: EditorChecksPort<T["report"], T["docx"]>;
  readonly sources: EditorSourcesPort<T["draft"]>;
  readonly assistant: EditorAssistantPort<T["purpose"]>;
  readonly recordTransfer: EditorRecordTransfer;
  readonly signIn: EditorAaiSessionPort;
};

export type StandaloneEditorPorts<T extends EditorPortTypes = EditorPortTypes> = {
  readonly shell: "standalone";
  readonly saving: EditorFilePort<T["journal"]>;
  readonly rules: EditorPackageRulesPort;
  readonly checks: EditorChecksPort<T["report"], T["docx"]>;
  /** null until the student agrees that catalogues are asked directly; nothing is sent before that. */
  readonly sources: EditorSourcesPort<T["draft"]> | null;
  /** null until the student sets up a provider key of their own. */
  readonly assistant: EditorAssistantPort<T["purpose"]> | null;
  readonly recordTransfer: null;
  readonly signIn: EditorLocalProfile;
};

export type EditorPorts<T extends EditorPortTypes = EditorPortTypes> =
  InstitutionEditorPorts<T> | StandaloneEditorPorts<T>;
