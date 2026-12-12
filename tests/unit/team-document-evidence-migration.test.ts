import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// NF-S-TIM-DOK-SRV-2: the team document migration replaces six live functions
// with copies that differ from them only in the hunks below (the holder and
// the author of a team's shared document). The copies are checked here instead
// of by eye, and the down part must give back each live body verbatim.
const DIRECTORY = new URL("../../db/main/migrations/", import.meta.url);
const TEAM = "20261223350000_team_document_evidence.sql";

const migration = (name: string) => readFileSync(new URL(name, DIRECTORY), "utf8");
const upOf = (text: string) => text.slice(0, text.indexOf("-- migrate:down"));
const downOf = (text: string) => text.slice(text.indexOf("-- migrate:down"));

/** The one definition starting with `header` in `text`, to its closing `$$;`. */
function definitionOf(text: string, header: string): string {
  const at = text.indexOf(header);
  expect(at, header).toBeGreaterThanOrEqual(0);
  expect(text.indexOf(header, at + 1), `${header} twice`).toBe(-1);
  const end = text.indexOf("\n$$;", at);
  return text.slice(at, end + "\n$$;".length);
}
/** Replaces `from` by `to`, which must occur exactly once. */
function swap(text: string, from: string, to: string): string {
  expect(text.split(from).length - 1, from).toBe(1);
  return text.replace(from, () => to);
}
const replaced = (body: string) =>
  body.replace(/^CREATE FUNCTION /u, "CREATE OR REPLACE FUNCTION ");

type Copy = {
  name: string;
  source: string;
  /** How the live definition is made in its migration. */
  create: "CREATE" | "CREATE OR REPLACE";
  header: string;
  hunks: (body: string) => string;
};

const TEAM_TEXT = migration(TEAM);
const blockOf = (start: string, end: string) => {
  const from = TEAM_TEXT.indexOf(start);
  const to = TEAM_TEXT.indexOf(end, from);
  expect(from).toBeGreaterThanOrEqual(0);
  return TEAM_TEXT.slice(from, to + end.length);
};

const COPIES: Copy[] = [
  {
    name: "the 10-argument acceptance",
    source: "20261220490000_evidence_segment_v4_ingest.sql",
    create: "CREATE",
    header: "FUNCTION app.commit_evidence_segment(",
    hunks: (body) => {
      let b = swap(
        body,
        "  v_links jsonb;\nBEGIN",
        "  v_links jsonb;\n  v_author uuid;\n  v_team record;\nBEGIN",
      );
      b = swap(
        b,
        "  -- The app is authorized for this specific student assignment before any",
        blockOf(
          "  -- NF-S-TIM-DOK-SRV-2: a team's shared document is one chain",
          "    outcome := 'unauthorized'; RETURN NEXT; RETURN;\n  END IF;\n\n",
        ) + "  -- The app is authorized for this specific student assignment before any",
      );
      b = swap(
        b,
        "             v_actor.user_id, v_document.id) IS DISTINCT FROM l.link->>'aiTransferSha256'",
        "             v_author, v_document.id) IS DISTINCT FROM l.link->>'aiTransferSha256'",
      );
      return swap(
        b,
        "  outcome := 'reserved';",
        blockOf("  -- NF-S-TIM-DOK-SRV-2: the author of the segment", "  END IF;\n\n") +
          "  outcome := 'reserved';",
      );
    },
  },
  {
    name: "the context before a commit",
    source: "20261120200000_evidence_commit_context_version.sql",
    create: "CREATE",
    header: "FUNCTION app.evidence_commit_context(",
    hunks: (body) => {
      const b = swap(
        body,
        "  v_version integer;\nBEGIN",
        "  v_version integer;\n  v_team record;\nBEGIN",
      );
      return swap(
        b,
        "  SELECT d.* INTO v_document FROM evidence.document d\n",
        blockOf(
          "  -- NF-S-TIM-DOK-SRV-2: as the acceptance",
          "    outcome := 'not_found'; RETURN NEXT; RETURN;\n  END IF;\n\n",
        ) + "  SELECT d.* INTO v_document FROM evidence.document d\n",
      );
    },
  },
  {
    name: "the opening of a work",
    source: "20261221230000_open_work_v4.sql",
    create: "CREATE OR REPLACE",
    header: "FUNCTION app.open_student_work(",
    hunks: (body) => {
      let b = swap(
        body,
        "  v_revision_zero text;\nBEGIN",
        "  v_revision_zero text;\n  v_team uuid;\n  v_holder uuid;\n  v_link boolean := false;\nBEGIN",
      );
      b = swap(
        b,
        "  SELECT * INTO v_assignment FROM app.lock_student_assignment(p_assignment_id);\n",
        blockOf(
          "  -- NF-S-TIM-DOK-SRV-2: with a shared document",
          "  SELECT * INTO v_assignment FROM app.lock_student_assignment(p_assignment_id);\n",
        ),
      );
      b = swap(
        b,
        "  SELECT p.id INTO v_project_id FROM evidence.project p\n   WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id\n     AND p.principal_id = v_actor.user_id;\n  IF NOT FOUND THEN\n    IF p_start IS NOT TRUE THEN",
        blockOf(
          "  SELECT t.holder_id INTO v_holder FROM evidence.team_document t",
          "    IF p_start IS NOT TRUE THEN",
        ),
      );
      return swap(
        b,
        "  RETURN QUERY\n  SELECT 'opened'::text, d.id,",
        blockOf("  IF v_link THEN\n", "  END IF;\n\n") +
          "  RETURN QUERY\n  SELECT 'opened'::text, d.id,",
      );
    },
  },
  {
    name: "the signature of an acceptance",
    source: "20261019170000_evidence_acceptance_signature.sql",
    create: "CREATE",
    header: "FUNCTION app.attach_receipt_signature(",
    hunks: (body) =>
      swap(
        body,
        "   WHERE r.id = p_receipt_id AND r.institution_id = v_actor.institution_id AND r.principal_id = v_actor.user_id\n",
        "   WHERE r.id = p_receipt_id AND r.institution_id = v_actor.institution_id\n     AND (r.principal_id = v_actor.user_id\n          OR evidence.team_member_writes(r.evidence_package_id, r.institution_id, v_actor.user_id))\n",
      ),
  },
  {
    name: "the relation of an actor to a work",
    source: "20261113090000_course_team_earlier_work.sql",
    create: "CREATE OR REPLACE",
    header: "FUNCTION collaboration.actor_role(",
    hunks: (body) =>
      swap(
        body,
        "    WHEN institution.actor_assignment_role(p_assignment_id) = 'student' AND p_owner_id = a.user_id THEN 'student'\n",
        blockOf(
          "    -- NF-S-TIM-DOK-SRV-2: the work of the holder",
          "        WHEN institution.actor_group_work(p_assignment_id, p_owner_id) THEN 'teacher'\n      END\n",
        ) +
          "    WHEN institution.actor_assignment_role(p_assignment_id) = 'student' AND p_owner_id = a.user_id THEN 'student'\n",
      ).replace(
        "  FROM app.current_actor() a\n$$;",
        () =>
          "  FROM app.current_actor() a\n  CROSS JOIN LATERAL (SELECT app.team_document_team(p_assignment_id, p_owner_id) AS team_id) t\n$$;",
      ),
  },
  {
    name: "the access check of a work",
    source: "20261113090000_course_team_earlier_work.sql",
    create: "CREATE OR REPLACE",
    header: "FUNCTION institution.can(",
    hunks: (body) => {
      const b = swap(
        body,
        "  v_owner boolean;\nBEGIN",
        "  v_owner boolean;\n  v_team uuid;\nBEGIN",
      );
      return swap(
        b,
        "  v_owner := v_relation IS NOT DISTINCT FROM 'student' AND v_scope.principal_id = v_user;",
        blockOf(
          "  -- NF-S-TIM-DOK-SRV-2: as actor_role",
          "ELSE coalesce(app.shared_document_team_of(v_scope.assignment_id, v_user) = v_team, false) END;",
        ),
      );
    },
  },
];

describe("team document evidence migration", () => {
  it.each(COPIES)(
    "copies $name and differs only in the listed hunks",
    ({ source, create, header, hunks }) => {
      const live = replaced(definitionOf(upOf(migration(source)), `${create} ${header}`));
      expect(definitionOf(upOf(TEAM_TEXT), `CREATE OR REPLACE ${header}`)).toBe(hunks(live));
    },
  );

  it.each(COPIES)("gives back $name verbatim in the down part", ({ source, create, header }) => {
    const live = replaced(definitionOf(upOf(migration(source)), `${create} ${header}`));
    expect(definitionOf(downOf(TEAM_TEXT), `CREATE OR REPLACE ${header}`)).toBe(live);
  });
});
