import { createHash } from "node:crypto";

import { keptOf } from "./repository-details-routes.ts";
import { handedInOf } from "./research-attachment-routes.ts";
import type { Handlers } from "./server.ts";
import { readerOf } from "./state.ts";
import { THESIS_COMMITTEE_HANDLERS } from "./thesis-committee-routes.ts";
import { THESIS_HANDLERS } from "./thesis-routes.ts";
import { THESIS_TOPIC_HANDLERS } from "./thesis-topic-routes.ts";

// NF-S-REPOZITORIJ-SRV: the package of a defended thesis for the repository, on
// invented data only. It reads what the other thesis handlers of this dev server
// hold (stage, topic, committee), so the three never disagree. Like them it takes
// every work as a thesis; the real server decides through the mentorship (C-23).
// Only the student owner reads it (another reader is 404), and before the defense
// it is 409. The PDF is a tiny invented one, plain, as the real server answers
// while no PDF/A verifier is wired.

const PDF = Buffer.from("%PDF-1.7\n% izmisljeni paket za repozitorij\n", "latin1");

const first: NonNullable<Handlers["work.repository-package.get"]> = (context) => {
  const { state, account, params } = context;
  if (account === null) return { error: "unauthorized" };
  const work = state.works.find((entry) => entry.documentId === params.documentId);
  if (readerOf(state, work, account) !== "owner") return { error: "not_found" };
  const stageReply = THESIS_HANDLERS["work.thesis-stage.get"]?.(context as never) as
    | { status: 200; body: { stage: string; defenseAt: string | null; changedAt: string | null } }
    | undefined;
  if (stageReply?.body.stage !== "defended") return { error: "conflict" };
  const topic = (
    THESIS_TOPIC_HANDLERS["work.thesis-topic.get"]?.(context as never) as {
      body: { state: string; current: { title: string; summary: string } | null };
    }
  ).body;
  const committee = (
    THESIS_COMMITTEE_HANDLERS["work.thesis-committee.get"]?.(context as never) as {
      body: { members: unknown[] };
    }
  ).body.members;
  const mentor = state.accounts.find((entry) => entry.roles.includes("teacher"));
  const title = topic.current?.title ?? "Rad";
  return {
    status: 200,
    body: {
      standard: "dublin-core",
      metadata: {
        title,
        creator: `${account.givenName} ${account.familyName}`,
        advisor: mentor === undefined ? null : `${mentor.givenName} ${mentor.familyName}`,
        committee: committee as never,
        date: stageReply.body.defenseAt ?? stageReply.body.changedAt ?? new Date().toISOString(),
        type: "master_thesis" as const,
        publisher: "Fakultet urbanih studija",
        language: null,
        subject: [],
        description: topic.current?.summary ?? "",
      },
      licence: null,
      pdf: {
        filename: "rad.pdf",
        revision: Math.max(1, work?.revision ?? 1),
        format: "pdf",
        pdfBase64: PDF.toString("base64"),
        outputSha256: createHash("sha256").update(PDF).digest("hex"),
        reportHash: null,
      },
      gaps: ["keywords", "language", "licence", "pdfa"] as const,
    },
  };
};

// ED-NOV-02-SRV: the same package with the record the student keeps and the files handed in.
type FirstBody = Extract<
  Extract<ReturnType<typeof first>, { body?: unknown }>["body"],
  { standard: "dublin-core" }
>;
const second: NonNullable<Handlers["work.repository-package-second.get"]> = (context) => {
  const answer = first(context as never);
  if (!("body" in answer)) return answer;
  const { standard, metadata, pdf } = answer.body as FirstBody;
  const { details } = keptOf(context.state, context.params.documentId);
  const { language } = details;
  const own = <T extends { language: string }>(entries: readonly T[]): T | undefined =>
    entries.find((entry) => entry.language === language);
  const lacks = (entries: readonly { language: string }[]) =>
    language === null ? entries.length === 0 : own(entries) === undefined;
  return {
    status: 200,
    body: {
      standard,
      metadata: {
        ...metadata,
        title: own(details.titles)?.text ?? metadata.title,
        language,
        subject: own(details.keywords)?.words ?? [],
        description: own(details.abstracts)?.text ?? metadata.description,
      },
      details,
      pdf,
      attachments: handedInOf(context.state, context.params.documentId),
      gaps: [
        ...(lacks(details.abstracts) ? (["abstract"] as const) : []),
        ...(lacks(details.keywords) ? (["keywords"] as const) : []),
        ...(language === null ? (["language"] as const) : []),
        ...(details.access === null ? (["licence"] as const) : []),
        "pdfa",
      ],
    },
  };
};

export const REPOSITORY_PACKAGE_HANDLERS: Handlers = {
  "work.repository-package.get": first,
  "work.repository-package-second.get": second,
};
