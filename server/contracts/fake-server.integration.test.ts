import { request } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createFakeServer,
  FAKE_VECTOR_HEADER,
  ROUTE_TABLE,
  VECTORS,
  type FakeVector,
} from "./generated/fake-server/index.ts";
import { createClient } from "./generated/index.ts";
import { ROUTES } from "./index.ts";

const server = createFakeServer();
let port = 0;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

type Reply = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
};

/** A raw HTTP request, so every header a vector names is sent as it is. */
function send(
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body: string | Buffer = "",
): Promise<Reply> {
  // Node frames a DELETE body with neither a length nor chunks, as a browser does not:
  // a DELETE that carries a body (push.subscription.delete, SRV-PUSH) names its length.
  const framed =
    method === "DELETE" && body.length > 0 && headers["content-length"] === undefined
      ? { ...headers, "content-length": String(Buffer.byteLength(body)) }
      : headers;
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers: framed }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          // A JPEG or DOCX answer (SRV-1102, SRV-1310) is compared in Base64, as the vector writes it.
          body: Buffer.concat(chunks).toString(
            res.headers["content-type"] === "image/jpeg" ||
              res.headers["content-type"] === "image/png" ||
              res.headers["content-type"] === "image/webp" ||
              String(res.headers["content-type"]).startsWith("audio/") ||
              res.headers["content-type"] === "text/csv" ||
              res.headers["content-type"] === "text/calendar" ||
              res.headers["content-type"] === "application/pdf" ||
              res.headers["content-type"] === "application/vnd.oasis.opendocument.text" ||
              String(res.headers["content-type"]).startsWith(
                "application/vnd.openxmlformats-officedocument.",
              )
              ? "base64"
              : "utf8",
          ),
        }),
      );
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** A multipart body (SRV-1102): a contentMediaType field is a file part, Base64 in the vector. */
function multipartOf(v: FakeVector, body: Record<string, string>): Buffer {
  const boundary = /boundary=([^;]+)/u.exec(v.request.headers?.["content-type"] ?? "")?.[1];
  const schema = ROUTES.find((r) => r.id === v.route)?.request.body as
    { properties?: Record<string, { contentMediaType?: string }> } | undefined;
  const parts = Object.entries(body).map(([name, value]) => {
    const type = schema?.properties?.[name]?.contentMediaType;
    const head =
      type === undefined
        ? `Content-Disposition: form-data; name="${name}"`
        : `Content-Disposition: form-data; name="${name}"; filename="isjecak.jpg"\r\nContent-Type: ${type}`;
    const bytes = type === undefined ? Buffer.from(value) : Buffer.from(value, "base64");
    return Buffer.concat([
      Buffer.from(`--${boundary}\r\n${head}\r\n\r\n`),
      bytes,
      Buffer.from("\r\n"),
    ]);
  });
  return Buffer.concat([...parts, Buffer.from(`--${boundary}--\r\n`)]);
}

function sendVector(v: FakeVector): Promise<Reply> {
  const route = ROUTE_TABLE[v.route as keyof typeof ROUTE_TABLE];
  const params = v.request.params ?? {};
  let path = route.path.replace(/\{(\w+)\}/g, (_, name: string) =>
    encodeURIComponent(params[name] ?? ""),
  );
  const query = new URLSearchParams(v.request.query ?? {}).toString();
  if (query) path += `?${query}`;
  const { body, rawBody } = v.request;
  const text =
    rawBody ??
    (body !== undefined && route.body === "multipart/form-data"
      ? multipartOf(v, body as Record<string, string>)
      : body === undefined
        ? ""
        : route.body === "application/x-www-form-urlencoded"
          ? new URLSearchParams(body as Record<string, string>).toString()
          : JSON.stringify(body));
  return send(route.method, path, { ...v.request.headers, [FAKE_VECTOR_HEADER]: v.name }, text);
}

// A content-length the body does not have (invalid, mismatched, cut short) is
// refused or waited on by Node itself; fake-server.test.ts covers those vectors.
const overHttp = VECTORS.filter((v) => v.request.headers?.["content-length"] === undefined);

describe("fake server over HTTP", () => {
  it("sends all but the framing vectors over the wire", () => {
    // Five framing vectors per guarded mutation route: 36 on main, +5 revision-requests, +25 enrolment, notice and work language, +40 institution;
    // the submission and the replay (DAN-818), as the evidence routes, have two each (timeout and bad-request);
    // the client context (DAN-846) has four (no session, so no unauthorized vector);
    // the client error (DAN-1568) has four, as the client context;
    // the three WebAuthn routes (DAN-840-1) have four each, framing only: timeout, length twice, stream;
    // teacher.assignment-submissions.post (DAN-903-1) five, as the fast path;
    // student.enrollments.post and student.notice-read.post (SRV-02) five each;
    // the four mutation routes of SRV-03 five each; student.submission-notes.post (SRV-19) five;
    // sources.search.post (SRV-ED-IZVORI-PRETRAGA) five, as the lookup;
    // sources.lookup.post (SRV-7D) five, plus the work-source mutations (SRV-7C);
    // the detailed process summary (SRV-9D) adds five more.
    // public.verification.post (SRV-9B) four.
    // teacher.mentorship-request-decision.post (SRV-27) five.
    // work.consultation-records.post and work.consultation-additions.post (SRV-1105) five each.
    // student.source-proofs.post (SRV-1102) five.
    // teacher.deadline-extension.post (SRV-1108) five.
    // SRV-1105 has five framing vectors per mutation.
    // SRV-1104 has two content-length vectors per mutation.
    // teacher.merlin-packages.post (SRV-1110) five.
    // work.messages.post (SRV-1106) five.
    // work.milestones.patch (SRV-1103) five, teacher.working-criterion.put (SRV-1107) five.
    // student.assistant-request.post (SRV-1204) five.
    // work.direct-edit.put (SRV-1702) five.
    // Declaration save and upload have five framing vectors each.
    // F4-EDI-R20-SRV: work.comment-drafts-second.post five.
    // SRV-1703: work.comment-drafts.post, work.comment-draft.delete, work.comments.publish.post,
    // teacher.comment-bank.post, teacher.comment-bank.delete and work.review.post five each.
    // SRV-1407: the four mentorship request moves five each.
    // SRV-1408: five framing vectors each for the two membership writes.
    // SRV-1413: creating a mentor note has five framing vectors.
    // SRV-1701: five framing vectors for marking a notification read.
    // SRV-1601 adds five framing vectors for each of the three mutations.
    // SRV-1814: five framing vectors for the minimal problem report.
    // work.imports.post and work.imports.confirm.post (SRV-1803) five each.
    // teacher.assignment-copy.post (SRV-1904) five.
    // teacher.course-assignments-copy.post (FUN-KOPIJA-SRV) five.
    // NAS-KOLEGIJ-SRV: teacher.course-openings.post and the resolution five each.
    // institution.config-versions.post (SRV-1406) five.
    // SRV-1903: the student's withdrawal and the teacher's switch five each.
    // student-work.start.post (SRV-1412) five.
    // SRV-1306: five framing vectors each for the three legal hold routes.
    // SRV-1308: five framing vectors each for the two student data export mutations.
    // NF-S-IZVOZ-SVE-SRV: student.data-exports.post five.
    // work.event-disputes.post (SRV-1315) five.
    // institution.faculty-rules.post (SRV-2001) five.
    // SRV-1520: five framing vectors each for details, delete, submit, request-revision and approve.
    // SRV-1521: five framing vectors each for the milestone template PUT and the plan POST (add), and five for apply-template.
    // SRV-1530: work.interview-* have eight framing vectors in all (the bodies of five mutations).
    // SRV-V17-TEMPLATE-ADMIN: five framing vectors for the work template PUT.
    // SRV-V17-TEMPLATE-ASSIGN: five framing vectors for the assignment template PUT.
    // SRV-V17-FORMAT-RULES: a GET, so no framing vectors.
    // SRV-1606: five framing vectors for work.return-for-revision.post.
    // SRV-1230: work.assistant-match.post five.
    // PIL-P1-RITAM-SRV: work.input-rhythm.post, .delete and teacher.input-rhythm.put five each.
    // PIL-K-RAZGOVOR-SRV: work.interview-notes.post two.
    // INT-21 C: work.restore.post five.
    // PIL-K-IZJAVA-SRV: teacher.declaration-required.put five, submission.submit-second.post two (as submit).
    // IDE-F3-SRV-PREDAJA-BLOK: submission.submit-third.post two (as submit).
    // work.comments.publish-selected.post five.
    // PIL-P1-RITAM-PREDMET-SRV: teacher.input-rhythm.delete and teacher.course-input-rhythm.put five each.
    // PIL-P1-PODUDARANJE-OBJASNJENJE-SRV: work.assistant-match-explanation.post five.
    // SRV-MENTOR-2: the five thesis writes (forms, setting, form state, consent, stage) five each.
    // SRV-V16-TEMA-PRIJEDLOG: work.thesis-topic.put and work.thesis-topic-decision.post five each.
    // SRV-V16-POVJERENSTVO-ZAPIS: work.thesis-committee.put five.
    // SRV-ED43-DORADA-POSALJI: collaboration.revision-send.post five.
    // SRV-ED-KOM-POTVRDA: collaboration.comment-confirmation.post five.
    // SRV-ED-KOM-VISE-MJESTA: collaboration.comment-place.post five.
    // OC-22: collaboration.comment-criterion.post five.
    // ED-OGL-18-MJESTO-SRV: collaboration.placed-comment.post five.
    // SRV-IZJAVA-PITANJE: teacher.declaration-question.put five.
    // SRV-ADMIN-1: support.problem-report-status.post five.
    // SRV-ADMIN-2: institution.roster-imports.post and institution.roster-import-confirm.post five each.
    // SRV-V22-ISVU-POPIS: institution.isvu-roster-imports.post five.
    // NF-N-ISVU-OCJ-SRV: teacher.isvu-grades-preview.post and teacher.isvu-grades-confirm.post five each.
    // SRV-MENTOR-1: mentorship.open.post, work.consultation-slot-requests.post,
    // work.consultation-slot-close.post, work.consultation-tasks.post and
    // work.consultation-task-mark.post five each.
    // SRV-MENTOR-3: work.self-note.put/.delete, work.reading-place.put/.delete and work.seen.post five each.
    // SRV-NF6-SIFRA: work.sealed-self-note.put/.delete and profile.self-note-key.put/.delete five each.
    // SRV-NF6-SIFRA-2: profile.self-note-key-checked.delete five.
    // IDE-R1: work.sealed-hole-note.put/.delete five each.
    // SRV-KARTA-RASPON-RUTA: work.origin-segments.post five.
    // SRV-V17-RUBRIC-DEF: teacher.assignment-rubric.put five.
    // SRV-V17-RUBRIC-LEVEL: teacher.work-rubric-mark.put five.
    // SRV-V17-BANK-EDIT: teacher.comment-bank-entry.put five.
    // SRV-V19-DNEVNIK-UGOVOR: practice.placements.post, practice.entries.post and practice.signoffs.post five each.
    // SRV-V19-RECENZIJA-UGOVOR: peer-review.round.put, peer-review.allocate.post, peer-review.review-withdrawal.post and student.peer-review.post five each.
    // Moderation and the author response add two writes, five each.
    // SRV-V19-GRUPA-UGOVOR: four mutating team routes five each.
    // SRV-NF4-KASNA-POLJE: institution.assignment-late-submission.put five; 5-M21-SRV: teacher.assignment-late-rule.put five; ED-NOV-16-SRV: teacher.assignment-source-rule.put five.
    // SRV-ASIST-PREKIDAC: teacher.course-assistant.put five.
    // SRV-NF4-IZNIMKA-ZAPIS: teacher.late-exception.post five.
    // TIM-ROK-IZNIMKA-SRV: teacher.team-deadline-grant.post five.
    // SRV-V15-UGOVOR: analysis.runs.post five.
    // SRV-V21-KOD-TESTOVI-RUTA: teacher.assignment-code-tests.put five.
    // SRV-ASIST-LIMIT-ADMIN: institution.assistant-request-limit.put five.
    // SRV-V18-KODIRANJE-GRADIVO: student.qual-materials.post and student.qual-material.delete five each.
    // SRV-V18-UPITNIK-AUTOR: teacher.questionnaires.post, teacher.questionnaire.patch and teacher.questionnaire-state.post five each.
    // SRV-V18-UPITNIK-ISPUNJAVANJE: student.questionnaire-responses.post and teacher.questionnaire-manual-responses.post five each.
    // SRV-V18-KODIRANJE-GRADIVO: student.qual-materials.post and student.qual-material.delete five each.
    // SRV-V18-KODIRANJE-SIFRARNIK: student.qual-codes.post, student.qual-code.patch and student.qual-code.delete five each.
    // SRV-V18-KODIRANJE-OZNAKE: student.qual-segments.post and student.qual-segment.delete five each.
    // SRV-ED42-PRIJEDLOZI: the four suggestion routes five each.
    // SRV-F4-PM2-R15: work.plan.put five.
    // F4-PM2-R08-SRV: student.accommodation.put five.
    // NF-PRAVEDNOST: student.accommodation-kinds.put five, as student.accommodation.put.
    // F4-PRE-R02-SRV: student.declaration-second.put five, as student.declaration.put.
    // SRV-1809: work.ai-transfer.post five; F4-MEN-R09-SRV: mentorship.working-style.put five.
    // AI-RECORDED-5000: student.declaration-third.put five, as student.declaration-second.put.
    // DIZAJN-27-11 1.1 (3): public.verification-code.post four, as public.verification.post.
    // TEH-135: public.drawing-verification.post four, as public.verification.post.
    // FUN-PLANER-SRV: teacher.assignment-milestones.put five.
    // F4-PM2-R21-SRV: work.cloud-imports.connect.post, work.cloud-imports.versions.post and cloud-imports.disconnect.post five each.
    // FUN-ASISTENT-POVRATNA-SRV: student.practice-feedback.post five.
    // SRV-PLAN-VERZIJA: work.plan.state.put five, as work.plan.put.
    // FUN-ASISTENT-POVRATNA-SRV2: teacher.practice-feedback.put five.
    // UVOZ-DOCX-FUSNOTE-SRV: work.imports.preview.post five, as work.imports.post.
    // UVOZ-SLIKA-SRV: work.imports.preview-images.post five, the same.
    // FUN-VJEZBA-RUBRIKA-OBJAVA-SRV: the teacher PUT adds five framing vectors.
    // SRV-ED-ZAPISNIK-POTVRDA: work.consultation-confirmation.post five.
    // SRV-ED-IZVOR-POTVRDA-UKLONI: student.source-proof.delete adds five framing vectors.
    // SRV-USTANOVA-ZNAK: institution.branding.put five.
    // SRV-ED-VERZIJA-TOCKA: work.checkpoints.post five.
    // Merge of main (comment confirmation five, comment places five) with SRV-USTANOVA-ZNAK five.
    // SRV-ED-PROFIL-ALATI: teacher.assignment-profile-tools.put five.
    // SRV-OBAV-ARHIVA: notifications archive, restore, snooze and muted-kinds put five each.
    // SRV-ED-ROK-FAKULTETA: institution.faculty-exam-terms.post five, .delete five.
    // SRV-ROK-V2: institution.faculty-exam-terms.second.post five.
    // SRV-ROK-PRIJEDLOZI: institution.faculty-exam-term-proposals.post, .confirm.post and .reject.post five each.
    // SRV-ME-PINS: me.pins.put five.
    // SRV-STANJE: profile.presence.put five.
    // ED-CIJELI-SRV-PRIVATNE-BILJESKE: work.teacher-notes.post and teacher.note.delete five each.
    // ED-D-AITRANSFER-SRV: evidence.commit-four.post three, as evidence.commit.post.
    // KOL-SRV-PRAVILA: teacher.course-passing-rules.put five framing vectors.
    // PROC-KT-SRV: work.milestone-versions.post, .confirm.post and .share.post five each.
    // PROC-DODATAK-SRV: student.addin-link.post, .delete, addin.pair.post and addin.records.post five each.
    // SIG-OTPORNOST-SRV: csp.reports.post and csp.report-uri.post five each.
    // MI-ALATI-SRV: support.network-tool-runs.post five.
    // SRV-STANJE-APP: ops.app-state.put five.
    // NF-N-OBAV-SRV: notifications.muted-kinds-all.put five.
    // NF-S-PRODULJ-SRV: student.deadline-request.post, .delete and teacher.deadline-request-decision.post five each.
    // SRV-SLIKA: me.profile-photo.put and me.profile-photo.delete five each.
    // SRV-DOPUSTENJE-INFRA: ops.infrastructure-permissions.post and ops.infrastructure-revocations.post five each.
    // SRV-STANJE: profile.presence.put five.
    // NF-KOL-TJEDNI-SRV: teacher.course-week.put, teacher.course-week-materials.post and .delete five each.
    // NF-N-SKUPNO-SRV: teacher.deadline-extension-some.post, teacher.returns-for-revision.post and
    // teacher.comments-publish.post five each.
    // NF-IZVORI-PROVJERA: student.work-sources.check.post five.
    // NF-N-OBRAZ-SRV: teacher.assessment-publication.post and teacher.assessment-publications.post five each.
    // NF-O-ALARMI-SRV: ops.alarm-acknowledgments.post, ops.incidents.post and
    // ops.incident-updates.post five each. NF-N-OBJAVA-SRV: teacher.course-announcements.post five.
    // NF-N-OCJENA-SRV: teacher.work-grade.put five.
    // NF-A-NOVA-GODINA-SRV: the year opening and its confirmation five each.
    // PROC-DRIVE-SRV: work.cloud-imports.milestone-versions.post five.
    // KOL-SILABUS-SRV: teacher.course-syllabus.put five.
    // SRV-LEKTA-REFERENCA-RUTA: student.work-sources.existence.post five.
    // R-8: work.source-checks.post five.
    // SRV-GDOCS: gdocs.connect.post and work.gdocs-export.post five each.
    // SRV-PDF-CITAC: work.source-annotations.post, .patch and .delete five each.
    // SRV-PRILOZI-ISTR: student.research-attachments.post and student.research-attachment.put five each.
    // PRILOG-CRTEZ-VERZIJE-SRV: student.work-drawings.post and student.work-drawing-versions.post five each.
    // SRV-LIT-UVOZ: student.work-sources.import.post five.
    // STU-PRODUZENJE-ZAHTJEV: student.extension-request.post and teacher.extension-request-decision.post five each.
    // ARH-E1b: student.extension-request.delete five.
    // STU-KALENDAR-VEZA: student.calendar-feed.post and .delete five each.
    // STE-KAL-1-SRV: student.calendar-feed-courses.post five.
    // NF-N-PRIGOVOR-SRV: student.assessment-objection.post and teacher.assessment-objection-answer.post five each.
    // NF-O-USTANOVE-SRV: ops.institutions.post, ops.institution-administrators.post and
    // ops.institution-branding.put five each.
    // NF-A-MENTOR-PRIJENOS-SRV: mentorship.transfer.post five.
    // SRV-PRAVILA-FAKULTETA: student.work-rules.put five.
    // NAS-PROTO-PODRIJETLO-SRV: collaboration.suggestion-origins.post five.
    // PORUKE-SRV: messages.conversations.post, messages.conversation-messages.post and messages.read.post five each.
    // POST-SRV-PORUKE-UTISAJ: messages.mute.post and messages.archive.post five each.
    // POST-SRV-PREDLOSCI-KOMENTARA: teacher.feedback-snippets.post, .put and .delete five each.
    // POST-SRV-OSOBNO-TEMELJ: settings.personal.patch four, as settings.values.put.
    // POST-SRV-MOJE-SESIJE: profile.session-close.post and profile.sessions-close-others.post five each.
    // SRV-LEKTA-ZAHTJEV-USTANOVE: lekta.faculty-requests.post five.
    // NF-ORIG-SEDMA-VRSTA: work.origin-changes.post, work.origin-change-explanation.post,
    // institution.origin-threshold-second.put and .delete five each.
    // SRV-ED-1: teacher.comment-bank-use.post, work.revision-plans.post and
    // work.revision-plan-steps.post five each.
    // SRV-PREDANO-2: teacher.defence-questions.post five.
    // SRV-PREDANO-1: teacher.private-notes.put five.
    // SRV-PREDANO-3: teacher.reading-progress.put five.
    // NF-O-PRIJAVE-SRV: ops.problem-report-updates.post and
    // support.problem-report-escalations.post five each.
    // SRV-PUSH: push.subscription.put, push.subscription.delete and push.preferences.put five each.
    // NF-A-UVOZ-NASTAVNIKA-SRV: institution.teacher-imports.post and institution.teacher-import-confirm.post five each.
    // SRV-PREDANO-5: teacher.text-notes.post, teacher.text-note.patch and
    // teacher.text-note.delete five each.
    // NF-A-MENTOR-ZAMJENA-SRV: mentorship.substitution.post, mentorship.substitution-decision.post and
    // mentorship.substitution-end.post five each.
    // SRV-PREDANO-4: teacher.work-conclusion.put and teacher.work-conclusion-publish.post five each.
    // SRV-PLAN-DORADE: work.marked-revision-plans.post and work.revision-plan-review.post five each.
    // SRV-PREDANO-6: teacher.work-conclusion-draft.put and teacher.work-conclusion-packages.post five each.
    // NF-A-OBAVIJEST-SRV: notifications.institution-announcements.post five.
    // PRAVO-IZVOZ-USTANOVA: ops.institution-exits.post and ops.institution-exit-runs.post five each.
    // teacher.studio.put and work.studio-exchange.post add five framing vectors each.
    // work.submission-acceptance.put adds five framing vectors.
    // SRV-PREDANO-7: teacher.version-reading-progress.put five.
    // SRV-PREDANO-8: teacher.consultation-record-confirmation.post five framing vectors.
    // STUDIO-09-SRV: work.studio-assessments.post adds five framing vectors.
    // STUDIO-15-SRV: teacher.defence.post and student.defence.post five each.
    // STUDIO-07-SRV: teacher.work-rubric-passages.put and teacher.work-rubric-examples.put five each.
    // RAD-PROFIL: student.work-profile.get, student.work-profile.patch and teacher.work-profile.get five more.
    // PRISTUP-ODLAZAK-SRV: institution.person-offboarding.post five.
    // PRISTUP-ROK-SRV: institution.role-expiry.post five.
    // UVOZ-SLIKA-SRV: work.imports.preview-images.post five.
    // STUDIO-13-SRV: eight POST routes (teacher.prep, student.prep, teacher.two-mentors,
    // teacher.reading-note, teacher.agreement, student.agreement, teacher.group-guides and
    // student.group-guide-step) five framing vectors each.
    // IDE-2FA-SRV: the five TOTP POST routes five each.
    // SRV-STU-PLAN: student.assignment-plan.put five framing vectors.
    // POST-SRV-MOJI-PODACI: profile.my-data-exports.post five.
    // POST-SRV-ODSUTNOST: profile.away.put five.
    // IDE-2FA-SRV-NASTAVNIK: institution.teacher-second-factor.put five.
    // ED-OGL-6-SRV: submission.submit-fourth.post two (as submit).
    // LM-POPRAVI-SRV: app-admin.lekta-editor-repair.put five.
    // NF-PORTFELJ: student.process-portfolio.post five.
    // IZVJ-UKLONI-IZVOR-SRV: work.report-exclusions.post and work.report-exclusion-restore.post five each.
    // SRV-PIL-UVODJENJE-PO-KOLEGIJIMA: institution.course-rollout.put and .delete five each.
    // ANON-OCJENJIVANJE-SRV: teacher.anonymous-grading.put five, .reveal.post five.
    // SRV-V19-KALIBRACIJA-SRV: peer-review.calibration-sample.post, student.peer-review-calibration-rating.post and student.peer-review-usefulness.post five each.
    // LTI13-SRV: lti.resource-link.post, lti.deep-link.post and lti.scores.post five each,
    // lti.initiation.post and lti.launch.post one each.
    // The Studio POST adds five framing vectors.
    // GLASOVNI-KOMENTAR-SRV: work.voice-comments.post and work.voice-comment.delete five each.
    // DIKTAT-GOVOR-SRV: work.dictation.post five.
    // PASTE-IZVOR-SRV: evidence.commit-paste.post three, as evidence.commit-four.post.
    // The submission identity lookup adds five framing vectors.
    // ARH-D4: institution.admin-course-handover.post five.
    // ARH-D1: the three appointment POSTs five each.
    // ARH-D2: student.work-trash.post, .work-restore.post, .work-deletion-request.post,
    // institution.deletion-request-approve.post and .deletion-request-reject.post five each.
    // ARH-D3: institution.legal-addendum.post and institution.legal-addendum-decision.post five each.
    // ED-FAK-06-SRV: sources.lookup-url.post five, as the lookup.
    // STUDIO-UGR-S7: student.studio.put five.
    // ARH-C1: teacher.work-rubric-mark-for-submission.put, .work-rubric-passages-for-submission.put,
    // .work-rubric-examples-for-submission.put, .work-conclusion-for-submission.put and
    // .working-criterion-for-submission.put five each.
    // ARH-C1: teacher.work-conclusion-publish-for-submission.post and
    // teacher.work-rubric-mark-for-draft.put five each.
    // AI-RAZINE-FAKULTET-RUTE-SRV: institution.ai-levels.post, institution.ai-level.put and
    // institution.ai-level-retire.post five each.
    // ARH-C1: work.review-second.post five.
    // ARH-S8c: teacher.assignment-submissions-second.post five.
    // S9b: teacher.work-teams-second.post five.
    // ARH-E5: institution.work-template-second.put five.
    // FAK-15-SRV: institution.admin-course-unit.put five.
    // RITAM-ROK-SRV: institution.admin-rhythm-unit.put five.
    // HR-1: sources.hrcak-search.post five, as sources.search.post.
    // FAK-10-SRV: institution.admin-ai-record.put and admin-ai-record-check.post ten.
    // IP-13: evidence.replay-authors.post two, as evidence.replay.post.
    // OC-50: teacher.work-rubric-passages-for-version.put five.
    // STE-UPI-1-SRV: teacher.questionnaire-results.post and .delete five each.
    // IDN-1-SRV: institution.study-status.post five.
    // ED-POB-26-SRV: student.work-source-records.put and .import.post five each.
    // ED-FAK-04-SRV: student.work-source-entries.put and .import.post five each.
    // OC-55: work.interview-question-close.post two (the two wrong lengths); OC-54: work.interview-question-criterion.put two.
    // PODUDARNOST-SRV: work.similarity.post five; PODUDARNOST-IZUZIMANJE-SRV: the exclusion and its restoration five each;
    // PODUDARNOST-POSTAVKE-SRV: teacher.assignment-similarity.put five.
    // ED-POB-54: work.version-note.put five.
    // ED-POB-120-SRV: work.imports.preview-lists.post five.
    // UVOZ-PREGLED-BEZ-SLIKA-SRV: work.imports.review.post five.
    // FAK-4-SRV: work.citation-style.put five.
    // ED-POB-120-SRV: work.imports.review-full.post and .preview-full.post five each.
    // ED-POB-34-SRV: work.imports.review-cited.post and .preview-cited.post five each.
    // ED-POB-101-SRV: work.imports.review-file.post and .preview-file.post five each.
    // ED-POB-114-SRV: work.imports.review-odt.post five.
    // ED-POB-62-SRV: work.imports.file.post five.
    // profile.appearance.put: five framing vectors.
    // collaboration.suggestions-list-reasons.post: five framing vectors.
    // EF-217: teacher.course-analytics.put five.
    // R-146: student.source-self-reports.post five.
    // R-122: teacher.course-origin-threshold-kinds.put five.
    // EF-14: student.submission-reflection.post five.
    // ED-NOV-02-SRV: work.repository-details.put five.
    // institution.withheld-items.post: five framing vectors.
    // OC-60: teacher.change-criterion.put five.
    // TEH-135: public.drawing-verification.post four framing vectors.
    // ED-POB-10.a: work.editing-place.put five.
    // R-205: work.paragraph-restores.post five.
    // AR0.2: three named-review mutations each add the five framing cases below.
    expect(VECTORS.length - overHttp.length).toBe(2362);
    for (const route of [
      "collaboration.shared-suggestions.post",
      "student.work.revision-share.delete",
      "student.work.revision-shares.post",
    ]) {
      expect(
        VECTORS.filter(
          (v) => v.route === route && v.request.headers?.["content-length"] !== undefined,
        )
          .map((v) => v.name)
          .sort(),
      ).toEqual([
        "body-stream-error",
        "body-timeout",
        "body-too-large",
        "content-length-invalid",
        "content-length-mismatch",
      ]);
    }
    expect(
      VECTORS.filter(
        (v) =>
          v.route === "work.submission-acceptance.put" &&
          v.request.headers?.["content-length"] !== undefined,
      )
        .map((v) => v.name)
        .sort(),
    ).toEqual([
      "body-stream-error",
      "body-timeout",
      "body-too-large",
      "content-length-invalid",
      "content-length-mismatch",
    ]);
    expect(
      VECTORS.filter(
        (v) =>
          v.route === "teacher.exercise-rubric-publication.put" &&
          v.request.headers?.["content-length"] !== undefined,
      )
        .map((v) => v.name)
        .sort(),
    ).toEqual([
      "body-stream-error",
      "body-timeout",
      "body-too-large",
      "content-length-invalid",
      "content-length-mismatch",
    ]);
  });

  it.each(overHttp.map((v) => [`${v.route} ${v.name}`, v] as const))(
    "%s: exactly the vector",
    async (_, v) => {
      const res = await sendVector(v);
      const { status, contentType, headers = {}, body } = v.response;
      expect(res.status).toBe(status);
      for (const [name, value] of Object.entries(headers)) expect(res.headers[name]).toEqual(value);
      expect(res.headers["content-type"]).toBe(contentType);
      if (body === undefined) expect(res.body).toBe("");
      else if (contentType === "application/json") expect(JSON.parse(res.body)).toEqual(body);
      else expect(res.body).toBe(body);
    },
  );

  it.each([
    ["GET", "/api/v1/health?x=1", 501, "not_implemented"],
    ["POST", "/api/v1/profile/interface-locale", 501, "not_implemented"],
    ["DELETE", "/api/v1/health", 405, "method_not_allowed"],
    ["GET", "/api/v1/evidence/replay", 405, "method_not_allowed"],
    ["GET", "/api/v1/evidence/replay-authors", 405, "method_not_allowed"],
    ["GET", "/api/v1/evidence/replay/extra", 404, "not_found"],
    ["GET", "/api/v1/evidence/team-changes", 405, "method_not_allowed"],
    ["GET", "/api/v1/evidence/commit", 405, "method_not_allowed"],
    ["GET", "/api/v1/health/extra", 404, "not_found"],
    ["GET", "/health", 404, "not_found"],
  ])("%s %s -> %i %s", async (method, path, status, code) => {
    const res = await send(method, path);
    expect(res.status).toBe(status);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(res.body)).toEqual({ error: code });
  });

  it("405 lists the allowed methods", async () => {
    const res = await send("PUT", "/api/v1/profile/interface-locale");
    expect(res.headers.allow).toBe("GET, POST");
  });

  it("answers 500 internal when it is picked, and the generated client knows the code", async () => {
    const pick = (async (url: URL, init: RequestInit) =>
      fetch(url, { ...init, headers: { [FAKE_VECTOR_HEADER]: "internal" } })) as typeof fetch;
    const call = createClient(`http://127.0.0.1:${port}`, pick);
    const none = { params: undefined, query: undefined, body: undefined };
    expect(await call("platform.health.get", none)).toEqual({
      ok: false,
      status: 500,
      code: "internal",
    });
  });

  it("the generated client reads the teacher's submissions of many assignments (DAN-903-1)", async () => {
    const route = "teacher.assignment-submissions.post";
    const vector = (name: string) => {
      const v = VECTORS.find((x) => x.route === route && x.name === name);
      if (v === undefined) throw new Error(`no vector ${name}`);
      return v;
    };
    // A browser sends the cookie and the origin itself; here the fetch adds them.
    const as = (name: string) =>
      createClient(`http://127.0.0.1:${port}`, (async (url: URL, init: RequestInit) =>
        fetch(url, {
          ...init,
          headers: { ...(init.headers as object), ...vector(name).request.headers },
        })) as typeof fetch);
    const ok = vector("submissions");
    expect(
      await as("submissions")(route, {
        params: undefined,
        query: undefined,
        body: ok.request.body as { assignmentIds: string[] },
      }),
    ).toEqual({ ok: true, status: 200, body: ok.response.body, headers: {} });
    const bad = vector("invalid-input");
    expect(
      await as("invalid-input")(route, {
        params: undefined,
        query: undefined,
        body: bad.request.body as { assignmentIds: string[] },
      }),
    ).toEqual({ ok: false, status: 422, code: "invalid_input" });
  });

  it("the generated client reads the teacher's access (DAN-903-2)", async () => {
    const route = "teacher.access.get";
    const vector = (name: string) => {
      const v = VECTORS.find((x) => x.route === route && x.name === name);
      if (v === undefined) throw new Error(`no vector ${name}`);
      return v;
    };
    const as = (name: string) =>
      createClient(`http://127.0.0.1:${port}`, (async (url: URL, init: RequestInit) =>
        fetch(url, {
          ...init,
          headers: { ...vector(name).request.headers, [FAKE_VECTOR_HEADER]: name },
        })) as typeof fetch);
    const none = { params: undefined, query: undefined, body: undefined };
    for (const name of ["allowed", "denied"])
      expect(await as(name)(route, none)).toEqual({
        ok: true,
        status: 200,
        body: vector(name).response.body,
        headers: {},
      });
    expect(await as("unauthorized")(route, none)).toEqual({
      ok: false,
      status: 401,
      code: "unauthorized",
    });
    expect(await as("unavailable")(route, none)).toEqual({
      ok: false,
      status: 503,
      code: "unavailable",
    });
  });

  it("the generated client reads the download manifest (DAN-931)", async () => {
    const route = "downloads.manifest.get";
    const vector = (name: string) => {
      const v = VECTORS.find((x) => x.route === route && x.name === name);
      if (v === undefined) throw new Error(`no vector ${name}`);
      return v;
    };
    const as = (name: string) =>
      createClient(`http://127.0.0.1:${port}`, (async (url: URL, init: RequestInit) =>
        fetch(url, { ...init, headers: { [FAKE_VECTOR_HEADER]: name } })) as typeof fetch);
    const none = { params: undefined, query: undefined, body: undefined };
    const ready = await as("ready")(route, none);
    expect(ready).toEqual({
      ok: true,
      status: 200,
      body: vector("ready").response.body,
      headers: {},
    });
    expect(ready.ok ? ready.body.packages.map((p) => `${p.system} ${p.architecture}`) : []).toEqual(
      ["macos arm64", "macos x64", "windows arm64", "windows x64"],
    );
    expect(await as("ready-empty")(route, none)).toEqual({
      ok: true,
      status: 200,
      body: { packages: [] },
      headers: {},
    });
    expect(await as("unavailable")(route, none)).toEqual({
      ok: false,
      status: 503,
      code: "unavailable",
    });
  });

  it("the generated client reads the state of each own work (DAN-989-1)", async () => {
    const route = "student.assignment-work.get";
    const vector = (name: string) => {
      const v = VECTORS.find((x) => x.route === route && x.name === name);
      if (v === undefined) throw new Error(`no vector ${name}`);
      return v;
    };
    const as = (name: string) =>
      createClient(`http://127.0.0.1:${port}`, (async (url: URL, init: RequestInit) =>
        fetch(url, {
          ...init,
          headers: { ...vector(name).request.headers, [FAKE_VECTOR_HEADER]: name },
        })) as typeof fetch);
    const none = { params: undefined, query: undefined, body: undefined };
    const ready = await as("ready")(route, none);
    expect(ready).toEqual({
      ok: true,
      status: 200,
      body: vector("ready").response.body,
      headers: {},
    });
    expect(ready.ok ? ready.body.assignments.map((row) => row.workState) : []).toEqual([
      "in_progress",
      "not_started",
      "submitted",
    ]);
    expect(await as("ready-empty")(route, none)).toEqual({
      ok: true,
      status: 200,
      body: { assignments: [] },
      headers: {},
    });
    for (const [name, status, code] of [
      ["signed-out", 401, "unauthorized"],
      ["unavailable", 503, "unavailable"],
    ] as const)
      expect(await as(name)(route, none)).toEqual({ ok: false, status, code });
  });

  it("the generated client reads when each own submission was confirmed (SRV-NF1-PREDANO)", async () => {
    const route = "student.assignment-submissions.get";
    const vector = (name: string) => {
      const v = VECTORS.find((x) => x.route === route && x.name === name);
      if (v === undefined) throw new Error(`no vector ${name}`);
      return v;
    };
    const as = (name: string) =>
      createClient(`http://127.0.0.1:${port}`, (async (url: URL, init: RequestInit) =>
        fetch(url, {
          ...init,
          headers: { ...vector(name).request.headers, [FAKE_VECTOR_HEADER]: name },
        })) as typeof fetch);
    const none = { params: undefined, query: undefined, body: undefined };
    const ready = await as("ready")(route, none);
    expect(ready).toEqual({
      ok: true,
      status: 200,
      body: vector("ready").response.body,
      headers: {},
    });
    expect(ready.ok ? ready.body.assignments.map((row) => row.afterDeadline) : []).toEqual([
      null,
      false,
      true,
    ]);
    expect(await as("ready-empty")(route, none)).toEqual({
      ok: true,
      status: 200,
      body: { assignments: [] },
      headers: {},
    });
    for (const [name, status, code] of [
      ["signed-out", 401, "unauthorized"],
      ["unavailable", 503, "unavailable"],
    ] as const)
      expect(await as(name)(route, none)).toEqual({ ok: false, status, code });
  });

  it("the generated client reads the student's own access log page by page (DAN-904)", async () => {
    const route = "student.access-log.get";
    const vector = (name: string) => {
      const v = VECTORS.find((x) => x.route === route && x.name === name);
      if (v === undefined) throw new Error(`no vector ${name}`);
      return v;
    };
    const as = (name: string) =>
      createClient(`http://127.0.0.1:${port}`, (async (url: URL, init: RequestInit) =>
        fetch(url, {
          ...init,
          headers: { ...vector(name).request.headers, [FAKE_VECTOR_HEADER]: name },
        })) as typeof fetch);
    const params = { documentId: "izmisljeni-rad-0001" };
    const first = await as("first-page")(route, { params, query: {}, body: undefined });
    expect(first).toEqual({
      ok: true,
      status: 200,
      body: vector("first-page").response.body,
      headers: {},
    });
    // The next page starts from the cursor the first one gave.
    const next = (first.ok ? first.body.next : null) ?? {};
    expect(await as("continued")(route, { params, query: next, body: undefined })).toEqual({
      ok: true,
      status: 200,
      body: vector("continued").response.body,
      headers: {},
    });
    for (const [name, status, code] of [
      ["not-found-or-not-the-owner", 404, "not_found"],
      ["unauthorized", 401, "unauthorized"],
    ] as const)
      expect(await as(name)(route, { params, query: {}, body: undefined })).toEqual({
        ok: false,
        status,
        code,
      });
  });

  it("a health check without a pick gets its success vector", async () => {
    const res = await send("GET", "/api/v1/health");
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: "ok" });
  });
});
