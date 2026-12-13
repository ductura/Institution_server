-- migrate:up
-- NF-S-TIM-DOK-SRV-2 (Ductus#2071; contract docs/contracts/work-team-v1.md,
-- "Zajednički dokument"): a team with a shared document writes one evidence
-- chain, and every segment of it names the member who sent it (rule 8). Step 2
-- of three after 20261223260000 (the mode and the rights).
--
--   evidence.team_document   the evidence document of a team's shared
--                            document: the own work of the member who opened
--                            it first (its holder). The chain keeps its one
--                            principal, the holder, so its foreign keys, its
--                            signed receipts (principalId) and the
--                            reconstruction of a submission stay exactly as
--                            they are; one row per team, never changed
--   evidence.segment_author  who sent each segment of such a document: the
--                            member, by the session at the acceptance, never
--                            a value of the client; never changed
--
-- Who (C-23, from the relation): a current member of the team (a student of
-- the course, teams on, mode shared_document) opens, reads and commits into the
-- team's document through the same functions as into an own work; anyone
-- else, the holder after leaving the team included, gets the answer for a
-- document that is not theirs. Concurrent members meet the existing answers of
-- the chain (stale_base, chain_conflict with the state, keep_local) and of the
-- live channel (write token, conflict), the collaboration of a teacher's
-- direct edits; nothing is merged here. The teachers of the course read the
-- team's document as the work of its holder, as before.
--
--   app.open_student_work          a member opens the team's document; the
--                                  first opener's own work becomes it
--   app.evidence_commit_context    \  a current member commits as the holder;
--   app.commit_evidence_segment    /  the segment records the member (10 args;
--                                     the 11-argument wrapper calls it)
--   app.request_submission         the team's document only from a current
--                                  member, no other work from a member
--   app.attach_receipt_signature   the member signs the receipt of the own
--                                  acceptance, which names the holder
--   evidence.segment (trigger)     every acceptance (9, 10, 11 arguments): a
--                                  segment of the team's document only from
--                                  a current member
--   collaboration.actor_role       the holder's work is the team's: a current
--   institution.can                member is its student, the holder after
--                                  leaving is not
--   evidence.*_read policies       a current member reads the rows of the
--                                  team's document; a holder who left the
--                                  team no longer reads them
--   app.team_document_record       the segments of the team's document in
--                                  chain order with their authors, for its
--                                  current members and the teachers
--   app.work_team_part_states      a current member's part is the team's
--                                  document: the teachers' list of teams
--                                  (app.teacher_teams) and the leave rule see
--                                  its state, not the member's own works only
--   assistant.create_ai_transfer   the record of an AI transfer into the
--                                  team's document names the member who
--                                  sends it, from that member's conversation
--
-- Lock order: the team lock (app.team_action) before the package, the
-- assignment row and the document, everywhere; so a member never leaves
-- between the check and the segment, and nothing deadlocks with the setter.
-- Errors carry no input: ZD401 no session, ZD404 not there or no part in it.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app, collaboration, institution, assistant TO ductus_identity;

-- The identity side: who is a current member of which team with a shared
-- document. Callable only by the owners of the functions that need it.
SET LOCAL ROLE ductus_identity;

-- The team of a student on an assignment while the student writes into the
-- team's shared document: a current member, a student of the course, teams
-- on and the mode shared_document; otherwise NULL.
CREATE FUNCTION app.shared_document_team_of(p_assignment_id uuid, p_user_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.team_id
    FROM institution.work_team_members_now(p_assignment_id) m
   WHERE m.student_id = p_user_id
     AND (SELECT s.o_enabled FROM institution.work_team_setting_of(p_assignment_id) s)
     AND institution.work_team_document_mode_of(p_assignment_id) = 'shared_document'
     AND institution.work_relation(p_user_id, p_assignment_id) = 'student'
$$;

-- Every such team of the caller, on every assignment.
CREATE FUNCTION app.actor_shared_document_teams() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.array_agg(l.team_id), '{}'::uuid[])
    FROM app.current_actor() a
    CROSS JOIN LATERAL (
      SELECT DISTINCT ON (e.assignment_id) e.assignment_id, e.team_id, e.action
        FROM institution.work_team_member_event e
       WHERE e.student_id = a.user_id AND e.institution_id = a.institution_id
       ORDER BY e.assignment_id, e.seq DESC) l
   WHERE l.action = 'join'
     AND app.shared_document_team_of(l.assignment_id, a.user_id) = l.team_id
$$;

-- The lock of the teams of an assignment (institution.work_team_lock) for the
-- evidence side.
CREATE FUNCTION app.lock_team_document(p_assignment_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT institution.work_team_lock(p_assignment_id)
$$;

REVOKE ALL ON FUNCTION app.shared_document_team_of(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.actor_shared_document_teams() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lock_team_document(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.shared_document_team_of(uuid, uuid) TO ductus_evidence;
GRANT EXECUTE ON FUNCTION app.actor_shared_document_teams() TO ductus_evidence;
GRANT EXECUTE ON FUNCTION app.lock_team_document(uuid) TO ductus_evidence;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

CREATE TABLE evidence.team_document (
  document_id text NOT NULL,
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  team_id uuid NOT NULL,
  holder_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (document_id, institution_id),
  -- One document per team, and one team per own work of a holder.
  UNIQUE (team_id),
  UNIQUE (assignment_id, institution_id, holder_id),
  FOREIGN KEY (document_id, institution_id, holder_id)
    REFERENCES evidence.document (id, institution_id, principal_id)
);

CREATE TABLE evidence.segment_author (
  segment_id text NOT NULL,
  evidence_package_id text NOT NULL,
  institution_id uuid NOT NULL,
  document_id text NOT NULL,
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  -- The member whose session sent the segment.
  author_id uuid NOT NULL,
  PRIMARY KEY (segment_id, evidence_package_id, institution_id),
  UNIQUE (document_id, institution_id, revision),
  FOREIGN KEY (segment_id, evidence_package_id, institution_id)
    REFERENCES evidence.segment (id, evidence_package_id, institution_id),
  FOREIGN KEY (document_id, institution_id, revision)
    REFERENCES evidence.document_revision (document_id, institution_id, revision),
  FOREIGN KEY (document_id, institution_id) REFERENCES evidence.team_document (document_id, institution_id)
);
CREATE INDEX segment_author_author_idx ON evidence.segment_author (author_id, institution_id);

-- Written only inside the functions below; never changed, also not by the owner.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['team_document', 'segment_author'] LOOP
    EXECUTE format('ALTER TABLE evidence.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE evidence.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON evidence.%I TO ductus_evidence USING (true) WITH CHECK (true)',
                   'evidence_' || t || '_owner', t);
    EXECUTE format('REVOKE ALL ON evidence.%I FROM PUBLIC, ductus_app', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON evidence.%I '
                   'FOR EACH ROW EXECUTE FUNCTION evidence.reject_append_only_change()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON evidence.%I '
                   'FOR EACH STATEMENT EXECUTE FUNCTION evidence.reject_append_only_change()', t || '_no_truncate', t);
  END LOOP;
END
$$;

-- Every path that adds a segment (the 9-, 10- and 11-argument acceptance):
-- into a team's document only from a current member of the team, and from a
-- current member into no other work of the assignment.
CREATE FUNCTION evidence.guard_team_segment() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_team record;
BEGIN
  SELECT t.assignment_id, t.team_id INTO v_team FROM evidence.team_document t
   WHERE t.document_id = NEW.document_id AND t.institution_id = NEW.institution_id;
  IF v_team.team_id IS NOT NULL AND app.shared_document_team_of(
       v_team.assignment_id, (SELECT a.user_id FROM app.current_actor() a)) IS DISTINCT FROM v_team.team_id THEN
    RAISE EXCEPTION 'not a current member of the team' USING ERRCODE = 'ZD403';
  END IF;
  -- Nor a segment of another work of the assignment from a current member of
  -- a team with a shared document.
  IF v_team.team_id IS NULL AND EXISTS (
       SELECT 1 FROM evidence.document d
         JOIN evidence.project pr ON pr.id = d.project_id AND pr.institution_id = d.institution_id
        WHERE d.id = NEW.document_id AND d.institution_id = NEW.institution_id
          AND app.shared_document_team_of(pr.assignment_id, (SELECT a.user_id FROM app.current_actor() a)) IS NOT NULL) THEN
    RAISE EXCEPTION 'a member writes only into the team''s document' USING ERRCODE = 'ZD403';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER segment_team_member BEFORE INSERT ON evidence.segment
  FOR EACH ROW EXECUTE FUNCTION evidence.guard_team_segment();

-- The team whose shared document is the work of this holder on this
-- assignment, or NULL: for collaboration.actor_role and institution.can.
CREATE FUNCTION app.team_document_team(p_assignment_id uuid, p_holder_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.team_id FROM evidence.team_document t
   WHERE t.assignment_id = p_assignment_id AND t.holder_id = p_holder_id
$$;
REVOKE ALL ON FUNCTION app.team_document_team(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.team_document_team(uuid, uuid) TO ductus_identity;

-- The keys the read policies of the evidence tables let the caller see, as
-- one array read once per statement (an initplan, as 118 asks of every policy
-- helper): p_kind 'd' gives document ids, 'p' package ids, 't' only the
-- team's documents and 'h' only the left ones (for evidence.document, whose
-- own rows keep the owner comparison of 20261126100600). They are the
-- caller's own works (found by evidence_revision_principal_idx through their
-- revision 0) without the team's documents the caller held and has left, and
-- the team's documents the caller writes into as a current member. The
-- institution and the user are the session's (U1): p_owner only carries the
-- policies' actor row into the plan (193), and a key that is not the caller's
-- own gives no rows. Document and package ids are unique across institutions,
-- and every key here is of the caller's institution.
CREATE FUNCTION app.evidence_visible_keys(p_owner text, p_kind text) RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_teams uuid[] := '{}'::uuid[];
  v_documents text[];
BEGIN
  SELECT a.user_id, a.institution_id INTO v_actor FROM app.current_actor() a;
  IF v_actor.user_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('d', 'p', 't', 'h')
     OR p_owner IS DISTINCT FROM v_actor.institution_id::text || '/' || v_actor.user_id::text THEN
    RETURN '{}'::text[];
  END IF;
  IF EXISTS (SELECT 1 FROM evidence.team_document t WHERE t.institution_id = v_actor.institution_id) THEN
    v_teams := app.actor_shared_document_teams();
  END IF;
  IF p_kind = 't' THEN
    RETURN (SELECT coalesce(pg_catalog.array_agg(t.document_id), '{}'::text[]) FROM evidence.team_document t
             WHERE t.institution_id = v_actor.institution_id AND t.team_id = ANY (v_teams));
  END IF;
  IF p_kind = 'h' THEN
    RETURN (SELECT coalesce(pg_catalog.array_agg(t.document_id), '{}'::text[]) FROM evidence.team_document t
             WHERE t.institution_id = v_actor.institution_id AND t.holder_id = v_actor.user_id
               AND NOT (t.team_id = ANY (v_teams)));
  END IF;
  SELECT coalesce(pg_catalog.array_agg(DISTINCT x.document_id), '{}'::text[]) INTO v_documents
    FROM (SELECT r.document_id FROM evidence.document_revision r
           WHERE r.principal_id = v_actor.user_id AND r.institution_id = v_actor.institution_id AND r.revision = 0
             AND NOT EXISTS (SELECT 1 FROM evidence.team_document t
                              WHERE t.document_id = r.document_id AND t.institution_id = r.institution_id
                                AND NOT (t.team_id = ANY (v_teams)))
          UNION
          SELECT t.document_id FROM evidence.team_document t
           WHERE t.institution_id = v_actor.institution_id AND t.team_id = ANY (v_teams)) x;
  IF p_kind = 'd' THEN
    RETURN v_documents;
  END IF;
  RETURN (SELECT coalesce(pg_catalog.array_agg(k.id), '{}'::text[]) FROM evidence.package k
           WHERE k.document_id = ANY (v_documents) AND k.institution_id = v_actor.institution_id);
END
$$;
REVOKE ALL ON FUNCTION app.evidence_visible_keys(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.evidence_visible_keys(text, text) TO ductus_app;

-- The read policies of 20261126100600 with the team's document: still one
-- InitPlan, one lookup of the actor (193).
ALTER POLICY evidence_document_read ON evidence.document
  USING (((institution_id, principal_id) = (
            SELECT (actor_row.actor).institution_id, (actor_row.actor).user_id
            FROM (SELECT app.current_actor() AS actor OFFSET 0) AS actor_row)
          AND NOT (id = ANY ((
            SELECT app.evidence_visible_keys((actor_row.actor).institution_id::text || '/' || (actor_row.actor).user_id::text, 'h')
            FROM (SELECT app.current_actor() AS actor OFFSET 0) AS actor_row)::text[])))
         OR id = ANY ((
            SELECT app.evidence_visible_keys((actor_row.actor).institution_id::text || '/' || (actor_row.actor).user_id::text, 't')
            FROM (SELECT app.current_actor() AS actor OFFSET 0) AS actor_row)::text[]));
ALTER POLICY evidence_revision_read ON evidence.document_revision
  USING (document_id = ANY ((
    SELECT app.evidence_visible_keys((actor_row.actor).institution_id::text || '/' || (actor_row.actor).user_id::text, 'd')
    FROM (SELECT app.current_actor() AS actor OFFSET 0) AS actor_row
  )::text[]));
ALTER POLICY evidence_package_read ON evidence.package
  USING (document_id = ANY ((
    SELECT app.evidence_visible_keys((actor_row.actor).institution_id::text || '/' || (actor_row.actor).user_id::text, 'd')
    FROM (SELECT app.current_actor() AS actor OFFSET 0) AS actor_row
  )::text[]));
ALTER POLICY evidence_segment_read ON evidence.segment
  USING (document_id = ANY ((
    SELECT app.evidence_visible_keys((actor_row.actor).institution_id::text || '/' || (actor_row.actor).user_id::text, 'd')
    FROM (SELECT app.current_actor() AS actor OFFSET 0) AS actor_row
  )::text[]));
ALTER POLICY evidence_receipt_read ON evidence.receipt
  USING (evidence_package_id = ANY ((
    SELECT app.evidence_visible_keys((actor_row.actor).institution_id::text || '/' || (actor_row.actor).user_id::text, 'p')
    FROM (SELECT app.current_actor() AS actor OFFSET 0) AS actor_row
  )::text[]));

-- The segments of a team's document in chain order, each with its revision,
-- its author and the minute it was accepted; a segment from before the
-- document became the team's is its holder's. A document opened but without a
-- segment yet is one row with no revision. Only for app.team_document_record,
-- which checks the relation first.
CREATE FUNCTION app.team_document_segment_authors(p_assignment_id uuid, p_team_id uuid)
RETURNS TABLE (document_id text, revision bigint, author_id uuid, accepted_minute timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.document_id, s.revision, s.author_id, s.accepted_minute
    FROM evidence.team_document t
    LEFT JOIN LATERAL (
      SELECT (r.receipt_payload::jsonb->>'revision')::bigint AS revision,
             coalesce(a.author_id, g.principal_id) AS author_id,
             pg_catalog.date_trunc('minute', g.accepted_at) AS accepted_minute, g.sequence_from
        FROM evidence.package k
        JOIN evidence.segment g ON g.evidence_package_id = k.id AND g.institution_id = k.institution_id
        JOIN evidence.receipt r ON r.segment_id = g.id AND r.evidence_package_id = g.evidence_package_id
         AND r.institution_id = g.institution_id
        LEFT JOIN evidence.segment_author a ON a.segment_id = g.id AND a.evidence_package_id = g.evidence_package_id
         AND a.institution_id = g.institution_id
       WHERE k.document_id = t.document_id AND k.institution_id = t.institution_id) s ON true
   WHERE t.assignment_id = p_assignment_id AND t.team_id = p_team_id
   ORDER BY s.sequence_from NULLS FIRST
$$;
REVOKE ALL ON FUNCTION app.team_document_segment_authors(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.team_document_segment_authors(uuid, uuid) TO ductus_identity;

-- The acceptance with the team's document (20261220490000, unchanged but for
-- the holder and the author).
CREATE OR REPLACE FUNCTION app.commit_evidence_segment(
  p_evidence_package_id text,
  p_client_request_id text,
  p_expected_revision bigint,
  p_initial_document_hash text,
  p_final_document_hash text,
  p_descriptor jsonb,
  p_payload_sha256 text,
  p_storage_ref text,
  p_snapshot text,
  p_ai_transfer_links jsonb
) RETURNS TABLE (
  outcome text,
  committed_revision bigint,
  receipt_payload text,
  receipt_id uuid,
  signature jsonb,
  current_revision bigint,
  document_hash text,
  head_segment_hash text,
  last_sequence_to bigint
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_package evidence.package%ROWTYPE;
  v_project evidence.project%ROWTYPE;
  v_document evidence.document%ROWTYPE;
  v_assignment record;
  v_existing evidence.receipt%ROWTYPE;
  v_previous_receipt uuid;
  v_new_receipt uuid;
  v_revision bigint;
  v_now timestamptz;
  v_accepted_at text;
  v_descriptor record;
  v_receipt jsonb;
  v_receipt_text text;
  v_sequence_from bigint;
  v_sequence_to bigint;
  v_event_count integer;
  v_payload_bytes integer;
  v_links jsonb;
  v_author uuid;
  v_team record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;

  -- Validate scalar RPC arguments before asking the private descriptor helper.
  IF p_evidence_package_id IS NULL OR p_evidence_package_id !~ '^[a-z0-9][a-z0-9_-]{0,127}$'
     OR p_client_request_id IS NULL
     OR pg_catalog.btrim(p_client_request_id,
          ' ' || pg_catalog.chr(9) || pg_catalog.chr(10) || pg_catalog.chr(11) || pg_catalog.chr(12) || pg_catalog.chr(13)
          || pg_catalog.chr(160) || pg_catalog.chr(5760) || pg_catalog.chr(8192) || pg_catalog.chr(8193)
          || pg_catalog.chr(8194) || pg_catalog.chr(8195) || pg_catalog.chr(8196) || pg_catalog.chr(8197)
          || pg_catalog.chr(8198) || pg_catalog.chr(8199) || pg_catalog.chr(8200) || pg_catalog.chr(8201)
          || pg_catalog.chr(8202) || pg_catalog.chr(8232) || pg_catalog.chr(8233) || pg_catalog.chr(8239)
          || pg_catalog.chr(8287) || pg_catalog.chr(12288) || pg_catalog.chr(65279)) = ''
     OR p_client_request_id ~ '[[:cntrl:]]'
     OR length(p_client_request_id) + (
       SELECT count(*)
       FROM pg_catalog.regexp_split_to_table(p_client_request_id, '') AS codepoint(value)
       WHERE pg_catalog.octet_length(pg_catalog.convert_to(value, 'UTF8')) = 4
     ) > 128
     OR p_expected_revision IS NULL OR p_expected_revision < 0 OR p_expected_revision >= 9007199254740991
     OR p_initial_document_hash IS NULL OR p_initial_document_hash !~ '^[0-9a-f]{64}$'
     OR p_final_document_hash IS NULL OR p_final_document_hash !~ '^[0-9a-f]{64}$'
     OR p_payload_sha256 IS NULL OR p_payload_sha256 !~ '^[0-9a-f]{64}$'
     OR p_storage_ref IS NULL OR length(p_storage_ref) NOT BETWEEN 1 AND 2048 OR p_storage_ref ~ '[[:cntrl:]]'
     OR p_snapshot IS NULL OR pg_catalog.octet_length(p_snapshot) NOT BETWEEN 1 AND 2097152 THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  -- The snapshot is the document the segment ends in (4.10 t. 2): its bytes
  -- hash to the final document hash, or nothing is written.
  IF pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_snapshot, 'UTF8')), 'hex') <> p_final_document_hash THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;

  -- v4 (SRV-1809): the AI transfer links the segment's events name. v4 needs
  -- the array, empty when there are none; v2 and v3 carry none. At most
  -- 5000, assistant.ai_transfer_max(), the transfers one document can have.
  IF p_descriptor->>'evidenceSchema' = 'ductus-evidence-segment-v4' THEN
    IF p_ai_transfer_links IS NULL THEN
      outcome := 'invalid'; RETURN NEXT; RETURN;
    END IF;
  ELSIF p_ai_transfer_links IS NOT NULL AND p_ai_transfer_links <> '[]'::jsonb THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  IF p_ai_transfer_links IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(p_ai_transfer_links) <> 'array' THEN
      outcome := 'invalid'; RETURN NEXT; RETURN;
    END IF;
    IF pg_catalog.jsonb_array_length(p_ai_transfer_links) > 5000
       OR EXISTS (
         SELECT 1 FROM pg_catalog.jsonb_array_elements(p_ai_transfer_links) AS l(link)
          WHERE CASE WHEN pg_catalog.jsonb_typeof(l.link) <> 'object' THEN true
                ELSE (SELECT count(*) FROM pg_catalog.jsonb_object_keys(l.link)) <> 2
                  OR pg_catalog.jsonb_typeof(l.link->'aiTransferId') IS DISTINCT FROM 'string'
                  OR pg_catalog.jsonb_typeof(l.link->'aiTransferSha256') IS DISTINCT FROM 'string'
                  OR l.link->>'aiTransferId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
                  OR l.link->>'aiTransferSha256' !~ '^[0-9a-f]{64}$' END
       ) THEN
      outcome := 'invalid'; RETURN NEXT; RETURN;
    END IF;
    -- Normalized and ordered, so a retry compares them by value; NULL if none.
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'aiTransferId', l.link->>'aiTransferId', 'aiTransferSha256', l.link->>'aiTransferSha256')
           ORDER BY l.link->>'aiTransferId')
      INTO v_links FROM pg_catalog.jsonb_array_elements(p_ai_transfer_links) AS l(link);
    IF (SELECT count(DISTINCT l.link->>'aiTransferId') FROM pg_catalog.jsonb_array_elements(p_ai_transfer_links) AS l(link))
       <> pg_catalog.jsonb_array_length(p_ai_transfer_links) THEN
      outcome := 'invalid'; RETURN NEXT; RETURN;
    END IF;
  END IF;

  SELECT * INTO v_descriptor
    -- A v4 descriptor has v3's shape; only the schema name differs.
    FROM evidence.validate_segment_descriptor_v2(
           CASE WHEN p_descriptor->>'evidenceSchema' = 'ductus-evidence-segment-v4'
                THEN pg_catalog.jsonb_set(p_descriptor, '{evidenceSchema}', '"ductus-evidence-segment-v3"')
                ELSE p_descriptor END,
           p_payload_sha256);
  IF NOT FOUND THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  v_sequence_from := v_descriptor.sequence_from;
  v_sequence_to := v_descriptor.sequence_to;
  v_event_count := v_descriptor.event_count;
  v_payload_bytes := v_descriptor.payload_bytes;
  -- NF-S-TIM-DOK-SRV-2: a team's shared document is one chain, held by the
  -- member who opened it first. A current member writes into it as that
  -- holder, and the segment names the member as its author; anyone else, the
  -- holder after leaving the team included, is refused as for a document that
  -- is not theirs. The team lock comes first, as in app.team_action, so a
  -- member cannot leave between this check and the segment.
  v_author := v_actor.user_id;
  SELECT t.document_id, t.assignment_id, t.team_id, t.holder_id INTO v_team
    FROM evidence.package k
    JOIN evidence.team_document t ON t.document_id = k.document_id AND t.institution_id = k.institution_id
   WHERE k.id = p_evidence_package_id AND k.institution_id = v_actor.institution_id;
  IF v_team.team_id IS NOT NULL THEN
    PERFORM app.lock_team_document(v_team.assignment_id);
    IF app.shared_document_team_of(v_team.assignment_id, v_author) IS DISTINCT FROM v_team.team_id THEN
      outcome := 'unauthorized'; RETURN NEXT; RETURN;
    END IF;
    v_actor.user_id := v_team.holder_id;
  END IF;
  -- A current member of a team with a shared document writes into no other
  -- work of the assignment, an own work made before joining included: the
  -- team's document is the one chain (app.open_student_work opens it).
  IF v_team.team_id IS NULL AND EXISTS (
       SELECT 1 FROM evidence.package k
         JOIN evidence.project pr ON pr.id = k.project_id AND pr.institution_id = k.institution_id
        WHERE k.id = p_evidence_package_id AND k.institution_id = v_actor.institution_id
          AND app.shared_document_team_of(pr.assignment_id, v_author) IS NOT NULL) THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;

  -- The app is authorized for this specific student assignment before any
  -- idempotency lookup. Rows are locked in one fixed order: package,
  -- assignment, membership, document; this serializes concurrent reserves and
  -- holds the authority rows until commit, in the demo through the signature.
  SELECT p.* INTO v_package
    FROM evidence.package p
   WHERE p.id = p_evidence_package_id AND p.institution_id = v_actor.institution_id
     AND p.principal_id = v_actor.user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;
  SELECT pr.* INTO v_project
    FROM evidence.project pr
   WHERE pr.id = v_package.project_id AND pr.institution_id = v_package.institution_id;
  IF NOT FOUND OR v_project.principal_id <> v_actor.user_id THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;
  SELECT * INTO v_assignment FROM app.lock_student_assignment(v_project.assignment_id);
  IF NOT FOUND THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;
  IF p_descriptor->>'evidencePackageId' <> v_package.id
     OR p_descriptor->>'documentId' <> v_package.document_id
     OR p_descriptor->>'evidenceProfileId' <> v_package.evidence_profile_id THEN
    outcome := 'context_mismatch'; RETURN NEXT; RETURN;
  END IF;

  SELECT d.* INTO v_document
    FROM evidence.document d
   WHERE d.id = v_package.document_id AND d.institution_id = v_package.institution_id
     AND d.principal_id = v_actor.user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;

  -- t. 8: the authoritative idempotency check. A known key writes nothing.
  SELECT r.* INTO v_existing
    FROM evidence.receipt r
   WHERE r.evidence_package_id = v_package.id
     AND r.institution_id = v_package.institution_id
     AND r.principal_id = v_actor.user_id
     AND r.client_request_id = p_client_request_id;
  IF FOUND THEN
    IF v_existing.descriptor <> p_descriptor THEN
      outcome := 'idempotency_conflict';
    ELSIF (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'aiTransferId', t.ai_transfer_id::text, 'aiTransferSha256', t.ai_transfer_sha256)
                  ORDER BY t.ai_transfer_id::text)
             FROM evidence.segment_ai_transfer t
            WHERE t.segment_id = v_existing.segment_id AND t.evidence_package_id = v_existing.evidence_package_id
              AND t.institution_id = v_existing.institution_id) IS DISTINCT FROM v_links THEN
      outcome := 'idempotency_conflict';
    ELSIF v_existing.payload_sha256 <> p_payload_sha256 OR v_existing.segment_id <> p_descriptor->>'segmentId'
          OR v_existing.evidence_package_id <> p_evidence_package_id THEN
      outcome := 'invalid';
    ELSIF NOT evidence.acceptance_retry_matches(v_existing.id, v_document.id, v_actor.user_id, p_expected_revision, p_initial_document_hash, p_final_document_hash, p_storage_ref) THEN
      outcome := 'idempotency_conflict';
    ELSE
      outcome := CASE v_existing.status WHEN 'signed' THEN 'duplicate_signed' ELSE 'duplicate_pending' END;
      committed_revision := (v_existing.receipt_payload::jsonb->>'revision')::bigint;
      receipt_payload := v_existing.receipt_payload;
      receipt_id := v_existing.id;
      signature := v_existing.signature;
    END IF;
    RETURN NEXT; RETURN;
  END IF;

  -- New acceptance only (ADR 5.3 t. 8, PRODUCT 6 S3): the locked current
  -- version must be acknowledged by the student and open.
  IF NOT v_package.accepts_evidence OR NOT v_assignment.acknowledged
     OR v_assignment.opens_at > pg_catalog.clock_timestamp() THEN
    outcome := 'not_accepting'; RETURN NEXT; RETURN;
  END IF;
  IF v_payload_bytes > v_package.max_payload_bytes THEN
    outcome := 'too_large'; RETURN NEXT; RETURN;
  END IF;
  -- t. 9 to 12, in this order. A sequence going back is never a conflict.
  IF v_document.current_revision <> p_expected_revision THEN
    outcome := 'stale_base';
  ELSIF p_descriptor->>'predecessorSegmentHash' IS DISTINCT FROM v_package.head_segment_hash THEN
    outcome := 'chain_conflict';
  ELSIF v_sequence_from <= v_package.last_sequence_to THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  ELSIF v_sequence_from <> v_package.last_sequence_to + 1
        OR v_document.current_content_hash <> p_initial_document_hash THEN
    outcome := 'not_continuous';
  END IF;
  IF outcome IS NOT NULL THEN
    current_revision := v_document.current_revision;
    document_hash := v_document.current_content_hash;
    head_segment_hash := v_package.head_segment_hash;
    last_sequence_to := v_package.last_sequence_to;
    RETURN NEXT; RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM evidence.segment s
     WHERE s.evidence_package_id = v_package.id AND s.institution_id = v_package.institution_id
       AND s.id = p_descriptor->>'segmentId'
  ) THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  -- Each link names this student's record for this document with its hash,
  -- and a record not yet bound to a segment; one answer otherwise (C7).
  IF EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(COALESCE(v_links, '[]'::jsonb)) AS l(link)
     WHERE assistant.ai_transfer_link_sha256((l.link->>'aiTransferId')::uuid, v_package.institution_id,
             v_author, v_document.id) IS DISTINCT FROM l.link->>'aiTransferSha256'
        OR EXISTS (SELECT 1 FROM evidence.segment_ai_transfer t
                    WHERE t.ai_transfer_id = (l.link->>'aiTransferId')::uuid)
  ) THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;

  v_revision := v_document.current_revision + 1;
  v_previous_receipt := v_package.head_receipt_id;
  v_new_receipt := gen_random_uuid();
  v_now := clock_timestamp();
  v_accepted_at := pg_catalog.to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00.000"Z"');

  -- The document row is locked, so the guarded update always finds it.
  UPDATE evidence.document
     SET current_revision = v_revision, current_content_hash = p_final_document_hash
   WHERE id = v_document.id AND institution_id = v_document.institution_id
     AND current_revision = p_expected_revision AND current_content_hash = p_initial_document_hash;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'evidence document changed under its lock' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO evidence.document_revision (
    document_id, institution_id, revision, base_revision, principal_id, content_hash, created_at
  ) VALUES (
    v_document.id, v_document.institution_id, v_revision, p_expected_revision,
    v_actor.user_id, p_final_document_hash, v_now
  );
  -- The checkpoint's own key ties its hash to this revision (20261019150000).
  INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
  VALUES (v_document.id, v_document.institution_id, v_revision, p_snapshot);

  INSERT INTO evidence.segment (
    id, evidence_package_id, institution_id, document_id, principal_id, session_id,
    sequence_from, sequence_to, event_count, descriptor, segment_hash, payload_bytes,
    storage_ref, accepted_at
  ) VALUES (
    p_descriptor->>'segmentId', v_package.id, v_package.institution_id, v_document.id,
    v_actor.user_id, p_descriptor->>'sessionId', v_sequence_from, v_sequence_to,
    v_event_count, p_descriptor, p_payload_sha256, v_payload_bytes, p_storage_ref, v_now
  );
  INSERT INTO evidence.segment_ai_transfer (
    segment_id, evidence_package_id, institution_id, principal_id, ai_transfer_id, ai_transfer_sha256
  )
  SELECT p_descriptor->>'segmentId', v_package.id, v_package.institution_id, v_actor.user_id,
         (l.link->>'aiTransferId')::uuid, l.link->>'aiTransferSha256'
    FROM pg_catalog.jsonb_array_elements(COALESCE(v_links, '[]'::jsonb)) AS l(link);

  v_receipt := pg_catalog.jsonb_build_object(
    'receiptSchema', 'ductus-evidence-receipt-v2',
    'receiptId', v_new_receipt::text,
    'evidencePackageId', v_package.id,
    'documentId', v_document.id,
    'sessionId', p_descriptor->>'sessionId',
    'segmentId', p_descriptor->>'segmentId',
    'segmentHash', p_payload_sha256,
    'predecessorSegmentHash', v_package.head_segment_hash,
    'previousReceiptId', v_previous_receipt::text,
    'evidenceSchema', p_descriptor->>'evidenceSchema',
    'evidenceProfileId', v_package.evidence_profile_id,
    'sequenceFrom', v_sequence_from,
    'sequenceTo', v_sequence_to,
    'eventCount', v_event_count,
    'payloadBytes', v_payload_bytes,
    'acceptedAt', v_accepted_at,
    'revision', v_revision,
    'clientTransactionId', p_client_request_id,
    'evidenceDomainId', v_package.evidence_domain_id::text,
    'principalId', v_actor.user_id::text
  );
  v_receipt_text := evidence.canonical_receipt_v2(v_receipt);

  INSERT INTO evidence.receipt (
    id, evidence_package_id, institution_id, evidence_domain_id, segment_id, principal_id,
    client_request_id, previous_receipt_id, payload_sha256, descriptor, receipt_payload, status
  ) VALUES (
    v_new_receipt, v_package.id, v_package.institution_id, v_package.evidence_domain_id,
    p_descriptor->>'segmentId', v_actor.user_id, p_client_request_id, v_previous_receipt,
    p_payload_sha256, p_descriptor, v_receipt_text, 'pending_signature'
  );

  UPDATE evidence.package
     SET head_segment_hash = p_payload_sha256,
         head_receipt_id = v_new_receipt,
         last_sequence_to = v_sequence_to
   WHERE id = v_package.id AND institution_id = v_package.institution_id;

  -- NF-S-TIM-DOK-SRV-2: the author of the segment, the member who sent it.
  IF v_team.team_id IS NOT NULL THEN
    INSERT INTO evidence.segment_author (
      segment_id, evidence_package_id, institution_id, document_id, revision, author_id
    ) VALUES (
      p_descriptor->>'segmentId', v_package.id, v_package.institution_id, v_document.id, v_revision, v_author
    );
  END IF;

  outcome := 'reserved';
  committed_revision := v_revision;
  receipt_payload := v_receipt_text;
  receipt_id := v_new_receipt;
  RETURN NEXT;
END
$$;

-- The context before a commit with the team's document (20261120200000,
-- unchanged but for the holder).
CREATE OR REPLACE FUNCTION app.evidence_commit_context(p_document_id text, p_client_transaction_id text)
RETURNS TABLE (
  outcome text, evidence_package_id text, institution_id uuid, evidence_domain_id uuid, evidence_profile_id text,
  max_payload_bytes integer, transaction_known boolean,
  current_revision bigint, document_hash text, head_segment_hash text, last_sequence_to bigint,
  document_schema_version integer
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_package evidence.package%ROWTYPE;
  v_document evidence.document%ROWTYPE;
  v_assignment record;
  v_assignment_id uuid;
  v_known boolean;
  v_version integer;
  v_team record;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    outcome := 'unauthenticated'; RETURN NEXT; RETURN;
  END IF;
  -- The limits of the columns and of receipt v2: 1 to 256 characters for the
  -- document, 1 to 128 UTF-16 code units for the key, no control characters.
  IF p_document_id IS NULL OR pg_catalog.length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]'
     OR p_client_transaction_id IS NULL OR p_client_transaction_id = '' OR p_client_transaction_id ~ '[[:cntrl:]]'
     OR pg_catalog.length(p_client_transaction_id) + (
       SELECT pg_catalog.count(*)
         FROM pg_catalog.regexp_split_to_table(p_client_transaction_id, '') AS codepoint(value)
        WHERE pg_catalog.octet_length(pg_catalog.convert_to(value, 'UTF8')) = 4
     ) > 128 THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;

  -- NF-S-TIM-DOK-SRV-2: as the acceptance, a team's shared document is read
  -- as its holder's by a current member, and by no one else.
  SELECT t.assignment_id, t.team_id, t.holder_id INTO v_team FROM evidence.team_document t
   WHERE t.document_id = p_document_id AND t.institution_id = v_actor.institution_id;
  IF v_team.team_id IS NOT NULL THEN
    PERFORM app.lock_team_document(v_team.assignment_id);
    IF app.shared_document_team_of(v_team.assignment_id, v_actor.user_id) IS DISTINCT FROM v_team.team_id THEN
      outcome := 'not_found'; RETURN NEXT; RETURN;
    END IF;
    v_actor.user_id := v_team.holder_id;
  END IF;
  -- As the acceptance: a current member writes into no other work of the assignment.
  IF v_team.team_id IS NULL AND EXISTS (
       SELECT 1 FROM evidence.document d
         JOIN evidence.project pr ON pr.id = d.project_id AND pr.institution_id = d.institution_id
        WHERE d.id = p_document_id AND d.institution_id = v_actor.institution_id
          AND app.shared_document_team_of(pr.assignment_id, v_actor.user_id) IS NOT NULL) THEN
    outcome := 'not_found'; RETURN NEXT; RETURN;
  END IF;

  SELECT d.* INTO v_document FROM evidence.document d
   WHERE d.id = p_document_id AND d.institution_id = v_actor.institution_id AND d.principal_id = v_actor.user_id;
  IF FOUND THEN
    SELECT k.* INTO v_package FROM evidence.package k
     WHERE k.document_id = v_document.id AND k.institution_id = v_document.institution_id
       AND k.principal_id = v_actor.user_id
     ORDER BY k.created_at, k.id
     LIMIT 1;
  END IF;
  IF FOUND THEN
    SELECT p.assignment_id INTO v_assignment_id FROM evidence.project p
     WHERE p.id = v_package.project_id AND p.institution_id = v_package.institution_id
       AND p.principal_id = v_actor.user_id;
    -- Still an active student of the assignment (same check as the acceptance).
    SELECT * INTO v_assignment FROM app.lock_student_assignment(v_assignment_id);
  END IF;
  IF NOT FOUND THEN
    outcome := 'not_found'; RETURN NEXT; RETURN;
  END IF;

  v_known := EXISTS (
    SELECT 1 FROM evidence.receipt r
     WHERE r.evidence_package_id = v_package.id AND r.institution_id = v_package.institution_id
       AND r.principal_id = v_actor.user_id AND r.client_request_id = p_client_transaction_id
  );
  -- The acceptance's condition for a new acceptance (ADR 5.3 t. 8), with its clock.
  IF NOT v_known AND (NOT v_package.accepts_evidence OR NOT v_assignment.acknowledged
                      OR v_assignment.opens_at > pg_catalog.clock_timestamp()) THEN
    outcome := 'not_accepting'; RETURN NEXT; RETURN;
  END IF;

  -- The version of the work is the schemaVersion of its revision 0 (Ductus
  -- document-schema-v2.md §7 t. 3), read from the checkpoint whose bytes are
  -- the hash recorded for revision 0; any other value, or none, is NULL.
  SELECT CASE evidence.document_object(c.body) -> 'schemaVersion'
           WHEN '1'::jsonb THEN 1 WHEN '2'::jsonb THEN 2 WHEN '3'::jsonb THEN 3 END
    INTO v_version
    FROM evidence.document_checkpoint c
    JOIN evidence.document_revision r
      ON r.document_id = c.document_id AND r.institution_id = c.institution_id AND r.revision = 0
   WHERE c.document_id = v_document.id AND c.institution_id = v_document.institution_id AND c.revision = 0
     AND r.content_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.body, 'UTF8')), 'hex');

  outcome := 'ok';
  evidence_package_id := v_package.id;
  institution_id := v_package.institution_id;
  evidence_domain_id := v_package.evidence_domain_id;
  evidence_profile_id := v_package.evidence_profile_id;
  max_payload_bytes := v_package.max_payload_bytes;
  transaction_known := v_known;
  current_revision := v_document.current_revision;
  document_hash := v_document.current_content_hash;
  head_segment_hash := v_package.head_segment_hash;
  last_sequence_to := v_package.last_sequence_to;
  document_schema_version := v_version;
  RETURN NEXT;
END
$$;

-- The opening of a work with the team's document (20261221230000, unchanged
-- but for the team).
CREATE OR REPLACE FUNCTION app.open_student_work(p_assignment_id uuid, p_start boolean DEFAULT true)
RETURNS TABLE (
  outcome text, document_id text, evidence_profile_id text, current_revision bigint,
  document_hash text, head_segment_hash text, last_sequence_to bigint, snapshot text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_assignment record;
  v_domains uuid[];
  v_project_id text;
  v_document_id text;
  v_kind text;
  v_revision_zero text;
  v_team uuid;
  v_holder uuid;
  v_link boolean := false;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthenticated'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  -- F4S-V4-STUDENT: a work is opened, or started, only by a person whose last
  -- login released the student affiliation. Anyone else reads not_found, as
  -- for an assignment that is not theirs, before any row is locked or written.
  IF NOT app.actor_student_affiliated() THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  -- NF-S-TIM-DOK-SRV-2: with a shared document a member of a team opens the
  -- team's one document, held by the member who opened it first; the first
  -- opener's own work becomes it. The team lock comes before the assignment
  -- row, in the order of app.team_action and app.set_assignment_team_setting.
  -- A holder who is no longer a member opens nothing of it (not_found).
  v_team := app.shared_document_team_of(p_assignment_id, v_actor.user_id);
  IF v_team IS NOT NULL THEN
    PERFORM app.lock_team_document(p_assignment_id);
    v_team := app.shared_document_team_of(p_assignment_id, v_actor.user_id);
  END IF;
  SELECT * INTO v_assignment FROM app.lock_student_assignment(p_assignment_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  IF NOT v_assignment.acknowledged OR v_assignment.opens_at > pg_catalog.clock_timestamp() THEN
    RETURN QUERY SELECT 'not_accepting'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;

  SELECT t.holder_id INTO v_holder FROM evidence.team_document t
   WHERE t.assignment_id = p_assignment_id AND t.institution_id = v_actor.institution_id
     AND (t.team_id = v_team OR t.holder_id = v_actor.user_id)
   ORDER BY (t.team_id = v_team) DESC NULLS LAST
   LIMIT 1;
  IF v_holder IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM evidence.team_document t
                    WHERE t.assignment_id = p_assignment_id AND t.institution_id = v_actor.institution_id
                      AND t.holder_id = v_holder AND t.team_id = v_team) THEN
      -- The own work is another team's document, or the team's document of a
      -- team the actor has left.
      RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    v_actor.user_id := v_holder;
  ELSIF v_team IS NOT NULL THEN
    v_link := true;
  END IF;

  SELECT p.id INTO v_project_id FROM evidence.project p
   WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id
     AND p.principal_id = v_actor.user_id;
  IF NOT FOUND THEN
    IF p_start IS NOT TRUE THEN
      RETURN QUERY SELECT 'not_started'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    SELECT pg_catalog.array_agg(d.id) INTO v_domains FROM evidence.domain d
     WHERE d.institution_id = v_actor.institution_id;
    -- The kind of the work is the kind of its assignment, fixed at the start,
    -- and with it the revision 0 the work begins from.
    v_kind := app.assignment_document_kind(p_assignment_id);
    IF pg_catalog.cardinality(v_domains) IS DISTINCT FROM 1 OR v_kind NOT IN ('text', 'slides', 'spreadsheet') THEN
      RETURN QUERY SELECT 'not_configured'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    v_revision_zero := CASE v_kind
      WHEN 'slides' THEN evidence.slides_revision_zero_document()
      WHEN 'spreadsheet' THEN '{"kind":"spreadsheet","schemaVersion":1,"sheets":[{"cells":{},"columns":10,"id":"00000000-0000-4000-8000-000000000000","name":"List1","rows":100}]}'::text
      ELSE evidence.revision_zero_document_v4() END;
    v_project_id := pg_catalog.gen_random_uuid()::text;
    INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
    VALUES (v_project_id, v_actor.institution_id, p_assignment_id, v_actor.user_id)
    ON CONFLICT (assignment_id, institution_id, principal_id) DO NOTHING;
    IF FOUND THEN
      v_document_id := pg_catalog.gen_random_uuid()::text;
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision,
                                     current_content_hash, document_kind)
      VALUES (v_document_id, v_actor.institution_id, v_project_id, v_actor.user_id, 0,
              pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_revision_zero, 'UTF8')), 'hex'),
              v_kind);
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
      SELECT d.id, d.institution_id, 0, d.principal_id, d.current_content_hash
        FROM evidence.document d WHERE d.id = v_document_id;
      INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
      VALUES (v_document_id, v_actor.institution_id, 0, v_revision_zero);
      INSERT INTO evidence.package (
        id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id,
        max_payload_bytes
      ) VALUES (
        pg_catalog.gen_random_uuid()::text, v_actor.institution_id, v_domains[1], v_document_id, v_project_id,
        v_actor.user_id, 'standard-v1', 2097152
      );
    ELSE
      SELECT p.id INTO STRICT v_project_id FROM evidence.project p
       WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id
         AND p.principal_id = v_actor.user_id;
    END IF;
  END IF;

  IF v_link THEN
    INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
    SELECT d.id, d.institution_id, p_assignment_id, v_team, d.principal_id
      FROM evidence.document d
     WHERE d.project_id = v_project_id AND d.institution_id = v_actor.institution_id
       AND d.principal_id = v_actor.user_id
     ORDER BY d.created_at, d.id
     LIMIT 1;
  END IF;

  RETURN QUERY
  SELECT 'opened'::text, d.id, k.evidence_profile_id, d.current_revision, d.current_content_hash,
         k.head_segment_hash, k.last_sequence_to, c.body
    FROM evidence.document d
    JOIN evidence.package k
      ON k.document_id = d.id AND k.institution_id = d.institution_id AND k.principal_id = d.principal_id
    LEFT JOIN evidence.document_checkpoint c
      ON c.document_id = d.id AND c.institution_id = d.institution_id AND c.revision = d.current_revision
   WHERE d.project_id = v_project_id AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_actor.user_id
   ORDER BY d.created_at, d.id, k.created_at, k.id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_configured'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
  END IF;
END
$$;

-- Is the actor a current member of the team whose shared document this
-- package is? For the signature of the member's own acceptance below.
CREATE FUNCTION evidence.team_member_writes(p_evidence_package_id text, p_institution_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM evidence.package k
      JOIN evidence.team_document t ON t.document_id = k.document_id AND t.institution_id = k.institution_id
     WHERE k.id = p_evidence_package_id AND k.institution_id = p_institution_id
       AND app.shared_document_team_of(t.assignment_id, p_user_id) = t.team_id)
$$;
REVOKE ALL ON FUNCTION evidence.team_member_writes(text, uuid, uuid) FROM PUBLIC;

-- The signature of an acceptance with the team's document (20261019170000,
-- unchanged but for the receipt of a current member, which names the holder;
-- it is still only a receipt this transaction wrote).
CREATE OR REPLACE FUNCTION app.attach_receipt_signature(
  p_receipt_id uuid, p_payload_digest_sha256 text, p_signature jsonb
) RETURNS TABLE (outcome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_receipt record;
  v_key evidence.signing_key%ROWTYPE;
  v_accepted_at timestamptz;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthorized'::text; RETURN;
  END IF;
  -- One check per statement, so no part runs on a value of the wrong type.
  IF p_receipt_id IS NULL OR p_payload_digest_sha256 IS NULL OR p_payload_digest_sha256 !~ '^[0-9a-f]{64}$'
     OR p_signature IS NULL OR pg_catalog.jsonb_typeof(p_signature) <> 'object' THEN
    RETURN QUERY SELECT 'invalid'::text; RETURN;
  END IF;
  -- The envelope of the receipt verifier: exactly these keys, Ed25519, raw,
  -- and 64 signature bytes in canonical unpadded base64url.
  IF (SELECT pg_catalog.array_agg(k ORDER BY k COLLATE "C") FROM pg_catalog.jsonb_object_keys(p_signature) AS k)
     IS DISTINCT FROM ARRAY['algorithm', 'keyId', 'keyVersion', 'signatureBase64Url', 'signatureEncoding'] THEN
    RETURN QUERY SELECT 'invalid'::text; RETURN;
  END IF;
  IF p_signature->'algorithm' <> '"Ed25519"'::jsonb OR p_signature->'signatureEncoding' <> '"raw"'::jsonb
     OR pg_catalog.jsonb_typeof(p_signature->'keyId') <> 'string'
     OR pg_catalog.jsonb_typeof(p_signature->'keyVersion') <> 'string'
     OR pg_catalog.jsonb_typeof(p_signature->'signatureBase64Url') <> 'string'
     OR (p_signature->>'signatureBase64Url') !~ '^[A-Za-z0-9_-]{85}[AQgw]$' THEN
    RETURN QUERY SELECT 'invalid'::text; RETURN;
  END IF;

  SELECT r.id, r.institution_id, r.evidence_domain_id, r.status, r.receipt_payload, r.xmin AS written_by
    INTO v_receipt
    FROM evidence.receipt r
   WHERE r.id = p_receipt_id AND r.institution_id = v_actor.institution_id
     AND (r.principal_id = v_actor.user_id
          OR evidence.team_member_writes(r.evidence_package_id, r.institution_id, v_actor.user_id))
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text; RETURN;
  END IF;
  IF v_receipt.status <> 'pending_signature' THEN
    RETURN QUERY SELECT 'already_signed'::text; RETURN;
  END IF;
  IF NOT evidence.inserted_by_current_transaction(v_receipt.written_by) THEN
    RETURN QUERY SELECT 'other_transaction'::text; RETURN;
  END IF;
  IF pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_receipt.receipt_payload, 'UTF8')), 'hex')
     <> p_payload_digest_sha256 THEN
    RETURN QUERY SELECT 'digest_mismatch'::text; RETURN;
  END IF;

  -- Held until commit, so a revocation waits for this signature.
  SELECT k.* INTO v_key FROM evidence.signing_key k WHERE k.key_id = p_signature->>'keyId' FOR SHARE;
  IF NOT FOUND OR v_key.key_version <> p_signature->>'keyVersion' THEN
    RETURN QUERY SELECT 'key_unknown'::text; RETURN;
  END IF;
  IF v_key.algorithm <> 'Ed25519' OR v_key.purpose <> 'receipt'
     OR v_key.evidence_domain_id <> v_receipt.evidence_domain_id OR v_key.institution_id <> v_receipt.institution_id THEN
    RETURN QUERY SELECT 'key_scope'::text; RETURN;
  END IF;
  IF v_key.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'key_revoked'::text; RETURN;
  END IF;
  v_accepted_at := (v_receipt.receipt_payload::jsonb->>'acceptedAt')::timestamptz;
  IF pg_catalog.clock_timestamp() < v_key.valid_from
     OR (v_key.valid_to IS NOT NULL AND v_accepted_at >= v_key.valid_to) THEN
    RETURN QUERY SELECT 'key_not_valid'::text; RETURN;
  END IF;

  UPDATE evidence.receipt
     SET status = 'signed', signature = p_signature, key_id = v_key.key_id
   WHERE id = v_receipt.id AND institution_id = v_receipt.institution_id;
  RETURN QUERY SELECT 'signed'::text;
END
$$;
-- Who may not submit a work of an assignment with a shared document: anyone
-- but a current member for the team's document (its holder after leaving the
-- team included), and a current member for any other work of the assignment
-- (an own work started before joining included). For app.request_submission.
CREATE FUNCTION evidence.team_submission_refused(p_document_id text, p_institution_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN t.team_id IS NOT NULL THEN app.shared_document_team_of(t.assignment_id, p_user_id) IS DISTINCT FROM t.team_id
    ELSE app.shared_document_team_of(pr.assignment_id, p_user_id) IS NOT NULL
  END
    FROM evidence.document d
    JOIN evidence.project pr ON pr.id = d.project_id AND pr.institution_id = d.institution_id
    LEFT JOIN evidence.team_document t ON t.document_id = d.id AND t.institution_id = d.institution_id
   WHERE d.id = p_document_id AND d.institution_id = p_institution_id
$$;
REVOKE ALL ON FUNCTION evidence.team_submission_refused(text, uuid, uuid) FROM PUBLIC;

-- The submission of a work (app.request_submission, as the live definition
-- holds it) with the team's document: refused as for a work that is not the
-- caller's, before anything is locked. One place, as 20261220910000 changes
-- its larger functions.
DO $$
DECLARE
  v_def text;
  v_old text := E'  SELECT pr.* INTO v_project\n    FROM evidence.document d\n';
BEGIN
  v_def := pg_catalog.pg_get_functiondef('app.request_submission(text,bigint)'::regprocedure);
  IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_old, ''))) / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'NF-S-TIM-DOK-SRV-2: app.request_submission does not contain the expected text';
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_old,
    E'  -- NF-S-TIM-DOK-SRV-2: a work of an assignment with a shared document.\n'
    '  IF coalesce(evidence.team_submission_refused(p_document_id, v_actor.institution_id, v_actor.user_id), false) THEN\n'
    '    RETURN QUERY SELECT ''unauthorized''::text, NULL::uuid, NULL::timestamptz, NULL::bigint, NULL::integer;\n'
    '    RETURN;\n'
    '  END IF;\n' || v_old);
END
$$;
REVOKE ALL ON FUNCTION app.request_submission(text, bigint) FROM PUBLIC;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

-- As 20261113090000, with the team's document.
CREATE OR REPLACE FUNCTION collaboration.actor_role(p_institution_id uuid, p_assignment_id uuid, p_owner_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_institution_id IS DISTINCT FROM a.institution_id THEN NULL
    WHEN institution.actor_assignment_role(p_assignment_id) = 'teacher'
         AND institution.actor_course_work(p_assignment_id, p_owner_id) THEN 'teacher'
    -- NF-S-TIM-DOK-SRV-2: the work of the holder of a team's shared document
    -- is the team's: a current member acts on it as its student, the holder
    -- after leaving the team does not.
    WHEN t.team_id IS NOT NULL THEN
      CASE
        WHEN institution.actor_assignment_role(p_assignment_id) = 'student'
             AND app.shared_document_team_of(p_assignment_id, a.user_id) = t.team_id THEN 'student'
        WHEN institution.actor_group_work(p_assignment_id, p_owner_id) THEN 'teacher'
      END
    WHEN institution.actor_assignment_role(p_assignment_id) = 'student' AND p_owner_id = a.user_id THEN 'student'
    WHEN institution.actor_group_work(p_assignment_id, p_owner_id) THEN 'teacher'
  END
  FROM app.current_actor() a
  CROSS JOIN LATERAL (SELECT app.team_document_team(p_assignment_id, p_owner_id) AS team_id) t
$$;

-- As 20261113090000, with the team's document; the same boundary as
-- actor_role, so 098 finds no cell where they differ.
CREATE OR REPLACE FUNCTION institution.can(p_action text, p_document_id text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_scope record;
  v_confirmed boolean;
  v_relation text;
  v_teacher boolean;
  v_owner boolean;
  v_team uuid;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('read', 'comment', 'open_fast_path', 'write', 'propose') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR p_document_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT s.institution_id, s.assignment_id, s.principal_id INTO v_scope
  FROM collaboration.document_scope(p_document_id) s;
  IF v_scope.institution_id IS DISTINCT FROM v_institution THEN
    RETURN false;
  END IF;

  v_confirmed := EXISTS (
    SELECT 1 FROM institution.institution_role r
    WHERE r.user_id = v_user AND r.institution_id = v_institution AND r.role = 'teacher'
      AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL
  );

  -- The actor's relation to the assignment of the work: through the course,
  -- or through the mentorship. An assignment has exactly one of the two.
  -- A teacher of the course only for a work not started before her
  -- membership (actor_course_work). Otherwise through a seminar group of it
  -- whose teacher the actor is and whose member the owner is, also when the
  -- actor is a student of the course; never for the actor's own work (as
  -- actor_role).
  SELECT CASE
           WHEN a.course_id IS NOT NULL THEN (
             SELECT CASE
                      WHEN m.role = 'teacher'
                           AND institution.actor_course_work(a.id, v_scope.principal_id) THEN 'teacher'
                      WHEN institution.actor_group_work(a.id, v_scope.principal_id) THEN 'teacher'
                      WHEN m.role = 'teacher' THEN NULL
                      ELSE m.role
                    END
             FROM (SELECT) one
             LEFT JOIN institution.course_member m
               ON m.course_id = a.course_id AND m.institution_id = v_institution
              AND m.user_id = v_user AND m.member_to IS NULL)
           ELSE (
             SELECT CASE WHEN ms.mentor_id = v_user THEN 'teacher'
                         WHEN ms.student_id = v_user THEN 'student' END
             FROM institution.mentorship ms
             WHERE ms.id = a.mentorship_id AND ms.institution_id = v_institution AND ms.ended_at IS NULL)
         END
  INTO v_relation
  FROM institution.assignment a
  WHERE a.id = v_scope.assignment_id AND a.institution_id = v_institution;

  v_teacher := v_relation IS NOT DISTINCT FROM 'teacher' AND v_confirmed;
  -- NF-S-TIM-DOK-SRV-2: as actor_role, the work of the holder of a team's
  -- shared document belongs to its current members.
  v_team := app.team_document_team(v_scope.assignment_id, v_scope.principal_id);
  v_owner := v_relation IS NOT DISTINCT FROM 'student'
    AND CASE WHEN v_team IS NULL THEN v_scope.principal_id = v_user
             ELSE coalesce(app.shared_document_team_of(v_scope.assignment_id, v_user) = v_team, false) END;

  RETURN CASE p_action
           WHEN 'read' THEN v_teacher OR v_owner
           WHEN 'write' THEN v_owner
           ELSE v_teacher
         END;
END
$$;

-- The segments of a team's shared document in chain order with the name of
-- each author (rule 8): for the current members of that team and the teachers
-- of the course, as app.team_document_changes. Where it shows who wrote, it is
-- the place and the source of a change, not a claim of authorship (rule 1).
-- No document yet is no rows.
CREATE FUNCTION app.team_document_record(p_assignment_id uuid, p_team_id uuid)
RETURNS TABLE (document_id text, revision bigint, author_id uuid, given_name text, family_name text,
               accepted_minute timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_part text;
BEGIN
  SELECT r.user_id, r.institution_id INTO v_user, v_institution FROM institution.require_actor() r;
  v_part := institution.work_relation(v_user, p_assignment_id);
  IF p_assignment_id IS NULL OR p_team_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM institution.assignment a
        WHERE a.id = p_assignment_id AND a.institution_id = v_institution AND a.course_id IS NOT NULL)
     OR NOT EXISTS (SELECT 1 FROM institution.work_team t
                     WHERE t.id = p_team_id AND t.assignment_id = p_assignment_id AND t.institution_id = v_institution)
     OR coalesce(v_part, '') NOT IN ('student', 'teacher')
     OR (v_part = 'student' AND NOT EXISTS (
           SELECT 1 FROM institution.work_team_members_now(p_assignment_id) m
            WHERE m.team_id = p_team_id AND m.student_id = v_user)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN QUERY
    SELECT s.document_id, s.revision, s.author_id, n.given_name, n.family_name, s.accepted_minute
      FROM app.team_document_segment_authors(p_assignment_id, p_team_id) s
      LEFT JOIN identity.person_name n ON n.user_id = s.author_id AND n.institution_id = v_institution
     ORDER BY s.revision NULLS FIRST;
END
$$;
REVOKE ALL ON FUNCTION app.team_document_record(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.team_document_record(uuid, uuid) TO ductus_app;

-- The record of an AI transfer (assistant.create_ai_transfer, 20261220440000,
-- unchanged but for the student). collaboration.import_owner_scope still says
-- who may (the student of the work: a current member for the team's document)
-- and gives the work, but its owner_id is the chain's holder. The transfer is
-- the sender's: from the sender's own conversation on the assignment, and the
-- record names the sender, the member whose segment the acceptance above holds
-- to it (v_author). For an own work the sender is the owner, as before. Changed
-- in its two places of the live body, as the submission paths below.
DO $do$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ($p$     AND c.student_id = scope.owner_id AND c.assignment_id = scope.assignment_id;
$p$,
     $p$     AND c.student_id = (SELECT a.user_id FROM app.current_actor() a) AND c.assignment_id = scope.assignment_id;
$p$),
    ($p$  VALUES (v_id, scope.institution_id, scope.owner_id, p_document_id, src.conversation_id, p_response_id,
$p$,
     $p$  VALUES (v_id, scope.institution_id, (SELECT a.user_id FROM app.current_actor() a), p_document_id,
          src.conversation_id, p_response_id,
$p$)
  ) AS t (old, new)
  LOOP
    v_def := pg_catalog.pg_get_functiondef('assistant.create_ai_transfer(text,uuid,text)'::regprocedure);
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')))
       / pg_catalog.length(v.old) <> 1 THEN
      RAISE EXCEPTION 'NF-S-TIM-DOK-SRV-2: assistant.create_ai_transfer does not contain the expected text once';
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$do$;
REVOKE ALL ON FUNCTION assistant.create_ai_transfer(text, uuid, text) FROM PUBLIC;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

-- The state of each student's part (app.work_team_part_states, 20261219310000)
-- with the team's document. A current member of a team with a shared document
-- writes only into the team's one document, which is its holder's work, so the
-- member's part is that document: 'in_progress' once it is opened, 'submitted'
-- while its submission is not withdrawn. It is the state of the team's work,
-- the same for every member, never a measure of who wrote how much (rule 2).
-- An own submission still counts, and anyone else keeps the old reading (the
-- holder after leaving the team included: the document is still that work).
-- Read by app.teacher_teams and institution.work_team_part_submitted (a member
-- leaves only until the part is submitted).
CREATE OR REPLACE FUNCTION app.work_team_part_states(p_assignment_id uuid, p_student_ids uuid[])
RETURNS TABLE (student_id uuid, work_state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT u.id,
         CASE
           WHEN EXISTS (SELECT 1 FROM evidence.submission s
                         WHERE s.assignment_id = p_assignment_id AND s.principal_id IN (u.id, d.holder_id)
                           AND NOT evidence.submission_withdrawn(s.id)) THEN 'submitted'
           WHEN d.holder_id IS NOT NULL THEN 'in_progress'
           WHEN EXISTS (SELECT 1 FROM evidence.project p
                         WHERE p.assignment_id = p_assignment_id AND p.principal_id = u.id) THEN 'in_progress'
           ELSE 'not_started'
         END
    FROM pg_catalog.unnest(p_student_ids) AS u (id)
    LEFT JOIN evidence.team_document d
      ON d.assignment_id = p_assignment_id
     AND d.team_id = app.shared_document_team_of(p_assignment_id, u.id)
$$;
REVOKE ALL ON FUNCTION app.work_team_part_states(uuid, uuid[]) FROM PUBLIC;

-- The submission of a team's shared document. Its holder submits it, as the
-- own work it is, only while a current member of the team (who submits for
-- the team is step 3). After leaving the team, or with teams off, neither the
-- document nor its submission is the holder's any more: the submission paths
-- answer as for a work that is not theirs (C-23), as the acceptance and
-- app.open_student_work do.
--   app.team_document_left            the holder of the team's document on the
--                                     assignment, while not a current member
--   app.request_submission            \
--   app.record_submission              > unauthorized (withdrawal: not_found),
--   app.withdraw_submission           /  after the team lock
--   app.my_submission_reconstruction  \
--   app.read_submission_record         > not_found; prepare_submission_receipt
--   app.read_submission_receipt       /  reads the record, so it has none
-- The readers on the identity side (my_submission_state, my_submission_history,
-- my_submission_confirmation_code) ask collaboration.actor_role, changed above.
CREATE FUNCTION app.team_document_left(p_assignment_id uuid, p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM evidence.team_document t
     WHERE t.assignment_id = p_assignment_id AND t.holder_id = p_user_id
       AND app.shared_document_team_of(p_assignment_id, p_user_id) IS DISTINCT FROM t.team_id)
$$;
REVOKE ALL ON FUNCTION app.team_document_left(uuid, uuid) FROM PUBLIC;

-- Later migrations (20261201100100, 20261220910000) changed some of these in
-- place, so, as there, each changes in one place of its live body; the bodies
-- are not repeated, and every replacement must apply exactly once.
DO $do$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('app.request_submission(text,bigint)',
     $p$  -- Lock order as in commit_evidence_segment: assignment and membership
$p$,
     $p$  -- NF-S-TIM-DOK-SRV-2: a team's shared document is submitted by its holder
  -- only while a current member of the team; the team lock first, as in the
  -- acceptance, so the holder cannot leave in between.
  IF app.team_document_team(v_project.assignment_id, v_actor.user_id) IS NOT NULL THEN
    PERFORM app.lock_team_document(v_project.assignment_id);
    IF app.team_document_left(v_project.assignment_id, v_actor.user_id) THEN
      RETURN QUERY SELECT 'unauthorized'::text, NULL::uuid, NULL::timestamptz, NULL::bigint, NULL::integer;
      RETURN;
    END IF;
  END IF;
  -- Lock order as in commit_evidence_segment: assignment and membership
$p$),
    ('app.record_submission(uuid,text)',
     $p$  -- Lock order as in request_submission: assignment and membership first.
$p$,
     $p$  -- NF-S-TIM-DOK-SRV-2: a team's shared document is submitted by its holder
  -- only while a current member of the team; the team lock first, as in the
  -- acceptance, so the holder cannot leave in between.
  IF app.team_document_team(v_request.assignment_id, v_actor.user_id) IS NOT NULL THEN
    PERFORM app.lock_team_document(v_request.assignment_id);
    IF app.team_document_left(v_request.assignment_id, v_actor.user_id) THEN
      RETURN QUERY SELECT 'unauthorized'::text, NULL::uuid, NULL::timestamptz, NULL::timestamptz, NULL::boolean;
      RETURN;
    END IF;
  END IF;
  -- Lock order as in request_submission: assignment and membership first.
$p$),
    ('app.withdraw_submission(uuid,text,text)',
     $p$  PERFORM 1 FROM app.lock_student_assignment(p_assignment_id);
$p$,
     $p$  -- NF-S-TIM-DOK-SRV-2: a team's shared document is submitted by its holder
  -- only while a current member of the team; the team lock first, as in the
  -- acceptance, so the holder cannot leave in between.
  IF app.team_document_team(p_assignment_id, v_actor.user_id) IS NOT NULL THEN
    PERFORM app.lock_team_document(p_assignment_id);
    IF app.team_document_left(p_assignment_id, v_actor.user_id) THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text, NULL::jsonb; RETURN;
    END IF;
  END IF;
  PERFORM 1 FROM app.lock_student_assignment(p_assignment_id);
$p$),
    ('app.my_submission_reconstruction(uuid)',
     $p$  IF p_assignment_id IS NULL THEN
$p$,
     $p$  -- NF-S-TIM-DOK-SRV-2: nor of a team's document the caller held and left.
  IF p_assignment_id IS NULL OR app.team_document_left(p_assignment_id, v_actor.user_id) THEN
$p$),
    ('app.read_submission_record(uuid)',
     $p$     AND s.principal_id = v_actor.user_id;
  IF NOT FOUND THEN
$p$,
     $p$     AND s.principal_id = v_actor.user_id
     -- NF-S-TIM-DOK-SRV-2: nor of a team's document the caller held and left.
     AND NOT app.team_document_left(s.assignment_id, s.principal_id);
  IF NOT FOUND THEN
$p$),
    ('app.read_submission_receipt(uuid)',
     $p$      AND NOT evidence.submission_withdrawn(s.id);
$p$,
     $p$      AND NOT evidence.submission_withdrawn(s.id)
      -- NF-S-TIM-DOK-SRV-2: nor of a team's document the caller held and left.
      AND NOT app.team_document_left(s.assignment_id, s.principal_id);
$p$)
  ) AS t (fn, old, new)
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v.fn::regprocedure);
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')))
       / pg_catalog.length(v.old) <> 1 THEN
      RAISE EXCEPTION 'NF-S-TIM-DOK-SRV-2: % does not contain the expected text once', v.fn;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$do$;
-- CREATE OR REPLACE keeps the grants; restated so none is executable by PUBLIC.
REVOKE ALL ON FUNCTION app.request_submission(text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.record_submission(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.withdraw_submission(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.my_submission_reconstruction(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.read_submission_record(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.read_submission_receipt(uuid) FROM PUBLIC;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app, collaboration, institution, assistant FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (docs/BACKEND.md §6).
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA evidence, app TO ductus_evidence;
GRANT CREATE ON SCHEMA app, collaboration, institution, assistant TO ductus_identity;
SET LOCAL ROLE ductus_evidence;
-- The state of a part back to the member's own works (20261219310000).
CREATE OR REPLACE FUNCTION app.work_team_part_states(p_assignment_id uuid, p_student_ids uuid[])
RETURNS TABLE (student_id uuid, work_state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT u.id,
         CASE
           WHEN EXISTS (SELECT 1 FROM evidence.submission s
                         WHERE s.assignment_id = p_assignment_id AND s.principal_id = u.id
                           AND NOT evidence.submission_withdrawn(s.id)) THEN 'submitted'
           WHEN EXISTS (SELECT 1 FROM evidence.project p
                         WHERE p.assignment_id = p_assignment_id AND p.principal_id = u.id) THEN 'in_progress'
           ELSE 'not_started'
         END
    FROM pg_catalog.unnest(p_student_ids) AS u (id)
$$;
REVOKE ALL ON FUNCTION app.work_team_part_states(uuid, uuid[]) FROM PUBLIC;
-- The submission paths back to their live bodies, each in the one place.
DO $do$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('app.request_submission(text,bigint)',
     $p$  -- NF-S-TIM-DOK-SRV-2: a team's shared document is submitted by its holder
  -- only while a current member of the team; the team lock first, as in the
  -- acceptance, so the holder cannot leave in between.
  IF app.team_document_team(v_project.assignment_id, v_actor.user_id) IS NOT NULL THEN
    PERFORM app.lock_team_document(v_project.assignment_id);
    IF app.team_document_left(v_project.assignment_id, v_actor.user_id) THEN
      RETURN QUERY SELECT 'unauthorized'::text, NULL::uuid, NULL::timestamptz, NULL::bigint, NULL::integer;
      RETURN;
    END IF;
  END IF;
  -- Lock order as in commit_evidence_segment: assignment and membership
$p$,
     $p$  -- Lock order as in commit_evidence_segment: assignment and membership
$p$),
    ('app.record_submission(uuid,text)',
     $p$  -- NF-S-TIM-DOK-SRV-2: a team's shared document is submitted by its holder
  -- only while a current member of the team; the team lock first, as in the
  -- acceptance, so the holder cannot leave in between.
  IF app.team_document_team(v_request.assignment_id, v_actor.user_id) IS NOT NULL THEN
    PERFORM app.lock_team_document(v_request.assignment_id);
    IF app.team_document_left(v_request.assignment_id, v_actor.user_id) THEN
      RETURN QUERY SELECT 'unauthorized'::text, NULL::uuid, NULL::timestamptz, NULL::timestamptz, NULL::boolean;
      RETURN;
    END IF;
  END IF;
  -- Lock order as in request_submission: assignment and membership first.
$p$,
     $p$  -- Lock order as in request_submission: assignment and membership first.
$p$),
    ('app.withdraw_submission(uuid,text,text)',
     $p$  -- NF-S-TIM-DOK-SRV-2: a team's shared document is submitted by its holder
  -- only while a current member of the team; the team lock first, as in the
  -- acceptance, so the holder cannot leave in between.
  IF app.team_document_team(p_assignment_id, v_actor.user_id) IS NOT NULL THEN
    PERFORM app.lock_team_document(p_assignment_id);
    IF app.team_document_left(p_assignment_id, v_actor.user_id) THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::text, NULL::text, NULL::jsonb; RETURN;
    END IF;
  END IF;
  PERFORM 1 FROM app.lock_student_assignment(p_assignment_id);
$p$,
     $p$  PERFORM 1 FROM app.lock_student_assignment(p_assignment_id);
$p$),
    ('app.my_submission_reconstruction(uuid)',
     $p$  -- NF-S-TIM-DOK-SRV-2: nor of a team's document the caller held and left.
  IF p_assignment_id IS NULL OR app.team_document_left(p_assignment_id, v_actor.user_id) THEN
$p$,
     $p$  IF p_assignment_id IS NULL THEN
$p$),
    ('app.read_submission_record(uuid)',
     $p$     AND s.principal_id = v_actor.user_id
     -- NF-S-TIM-DOK-SRV-2: nor of a team's document the caller held and left.
     AND NOT app.team_document_left(s.assignment_id, s.principal_id);
  IF NOT FOUND THEN
$p$,
     $p$     AND s.principal_id = v_actor.user_id;
  IF NOT FOUND THEN
$p$),
    ('app.read_submission_receipt(uuid)',
     $p$      AND NOT evidence.submission_withdrawn(s.id)
      -- NF-S-TIM-DOK-SRV-2: nor of a team's document the caller held and left.
      AND NOT app.team_document_left(s.assignment_id, s.principal_id);
$p$,
     $p$      AND NOT evidence.submission_withdrawn(s.id);
$p$)
  ) AS t (fn, old, new)
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v.fn::regprocedure);
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')))
       / pg_catalog.length(v.old) <> 1 THEN
      RAISE EXCEPTION 'NF-S-TIM-DOK-SRV-2: % does not contain the expected text once', v.fn;
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$do$;
-- CREATE OR REPLACE keeps the grants; restated so none is executable by PUBLIC.
REVOKE ALL ON FUNCTION app.request_submission(text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.record_submission(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.withdraw_submission(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.my_submission_reconstruction(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.read_submission_record(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.read_submission_receipt(uuid) FROM PUBLIC;
DROP FUNCTION app.team_document_left(uuid, uuid);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;

DROP FUNCTION app.team_document_record(uuid, uuid);
-- The record of an AI transfer back to the work's owner (20261220440000).
DO $do$
DECLARE
  v record;
  v_def text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ($p$     AND c.student_id = (SELECT a.user_id FROM app.current_actor() a) AND c.assignment_id = scope.assignment_id;
$p$,
     $p$     AND c.student_id = scope.owner_id AND c.assignment_id = scope.assignment_id;
$p$),
    ($p$  VALUES (v_id, scope.institution_id, (SELECT a.user_id FROM app.current_actor() a), p_document_id,
          src.conversation_id, p_response_id,
$p$,
     $p$  VALUES (v_id, scope.institution_id, scope.owner_id, p_document_id, src.conversation_id, p_response_id,
$p$)
  ) AS t (old, new)
  LOOP
    v_def := pg_catalog.pg_get_functiondef('assistant.create_ai_transfer(text,uuid,text)'::regprocedure);
    IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v.old, '')))
       / pg_catalog.length(v.old) <> 1 THEN
      RAISE EXCEPTION 'NF-S-TIM-DOK-SRV-2: assistant.create_ai_transfer does not contain the expected text once';
    END IF;
    EXECUTE pg_catalog.replace(v_def, v.old, v.new);
  END LOOP;
END
$do$;
REVOKE ALL ON FUNCTION assistant.create_ai_transfer(text, uuid, text) FROM PUBLIC;
CREATE OR REPLACE FUNCTION institution.can(p_action text, p_document_id text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_institution uuid;
  v_scope record;
  v_confirmed boolean;
  v_relation text;
  v_teacher boolean;
  v_owner boolean;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('read', 'comment', 'open_fast_path', 'write', 'propose') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;

  SELECT a.user_id, a.institution_id INTO v_user, v_institution FROM app.current_actor() a;
  IF v_user IS NULL OR p_document_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT s.institution_id, s.assignment_id, s.principal_id INTO v_scope
  FROM collaboration.document_scope(p_document_id) s;
  IF v_scope.institution_id IS DISTINCT FROM v_institution THEN
    RETURN false;
  END IF;

  v_confirmed := EXISTS (
    SELECT 1 FROM institution.institution_role r
    WHERE r.user_id = v_user AND r.institution_id = v_institution AND r.role = 'teacher'
      AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL
  );

  -- The actor's relation to the assignment of the work: through the course,
  -- or through the mentorship. An assignment has exactly one of the two.
  -- A teacher of the course only for a work not started before her
  -- membership (actor_course_work). Otherwise through a seminar group of it
  -- whose teacher the actor is and whose member the owner is, also when the
  -- actor is a student of the course; never for the actor's own work (as
  -- actor_role).
  SELECT CASE
           WHEN a.course_id IS NOT NULL THEN (
             SELECT CASE
                      WHEN m.role = 'teacher'
                           AND institution.actor_course_work(a.id, v_scope.principal_id) THEN 'teacher'
                      WHEN institution.actor_group_work(a.id, v_scope.principal_id) THEN 'teacher'
                      WHEN m.role = 'teacher' THEN NULL
                      ELSE m.role
                    END
             FROM (SELECT) one
             LEFT JOIN institution.course_member m
               ON m.course_id = a.course_id AND m.institution_id = v_institution
              AND m.user_id = v_user AND m.member_to IS NULL)
           ELSE (
             SELECT CASE WHEN ms.mentor_id = v_user THEN 'teacher'
                         WHEN ms.student_id = v_user THEN 'student' END
             FROM institution.mentorship ms
             WHERE ms.id = a.mentorship_id AND ms.institution_id = v_institution AND ms.ended_at IS NULL)
         END
  INTO v_relation
  FROM institution.assignment a
  WHERE a.id = v_scope.assignment_id AND a.institution_id = v_institution;

  v_teacher := v_relation IS NOT DISTINCT FROM 'teacher' AND v_confirmed;
  v_owner := v_relation IS NOT DISTINCT FROM 'student' AND v_scope.principal_id = v_user;

  RETURN CASE p_action
           WHEN 'read' THEN v_teacher OR v_owner
           WHEN 'write' THEN v_owner
           ELSE v_teacher
         END;
END
$$;

CREATE OR REPLACE FUNCTION collaboration.actor_role(p_institution_id uuid, p_assignment_id uuid, p_owner_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_institution_id IS DISTINCT FROM a.institution_id THEN NULL
    WHEN institution.actor_assignment_role(p_assignment_id) = 'teacher'
         AND institution.actor_course_work(p_assignment_id, p_owner_id) THEN 'teacher'
    WHEN institution.actor_assignment_role(p_assignment_id) = 'student' AND p_owner_id = a.user_id THEN 'student'
    WHEN institution.actor_group_work(p_assignment_id, p_owner_id) THEN 'teacher'
  END
  FROM app.current_actor() a
$$;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_evidence;

CREATE OR REPLACE FUNCTION app.open_student_work(p_assignment_id uuid, p_start boolean DEFAULT true)
RETURNS TABLE (
  outcome text, document_id text, evidence_profile_id text, current_revision bigint,
  document_hash text, head_segment_hash text, last_sequence_to bigint, snapshot text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_assignment record;
  v_domains uuid[];
  v_project_id text;
  v_document_id text;
  v_kind text;
  v_revision_zero text;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthenticated'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  -- F4S-V4-STUDENT: a work is opened, or started, only by a person whose last
  -- login released the student affiliation. Anyone else reads not_found, as
  -- for an assignment that is not theirs, before any row is locked or written.
  IF NOT app.actor_student_affiliated() THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  SELECT * INTO v_assignment FROM app.lock_student_assignment(p_assignment_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;
  IF NOT v_assignment.acknowledged OR v_assignment.opens_at > pg_catalog.clock_timestamp() THEN
    RETURN QUERY SELECT 'not_accepting'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
    RETURN;
  END IF;

  SELECT p.id INTO v_project_id FROM evidence.project p
   WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id
     AND p.principal_id = v_actor.user_id;
  IF NOT FOUND THEN
    IF p_start IS NOT TRUE THEN
      RETURN QUERY SELECT 'not_started'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    SELECT pg_catalog.array_agg(d.id) INTO v_domains FROM evidence.domain d
     WHERE d.institution_id = v_actor.institution_id;
    -- The kind of the work is the kind of its assignment, fixed at the start,
    -- and with it the revision 0 the work begins from.
    v_kind := app.assignment_document_kind(p_assignment_id);
    IF pg_catalog.cardinality(v_domains) IS DISTINCT FROM 1 OR v_kind NOT IN ('text', 'slides', 'spreadsheet') THEN
      RETURN QUERY SELECT 'not_configured'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
        NULL::bigint, NULL::text;
      RETURN;
    END IF;
    v_revision_zero := CASE v_kind
      WHEN 'slides' THEN evidence.slides_revision_zero_document()
      WHEN 'spreadsheet' THEN '{"kind":"spreadsheet","schemaVersion":1,"sheets":[{"cells":{},"columns":10,"id":"00000000-0000-4000-8000-000000000000","name":"List1","rows":100}]}'::text
      ELSE evidence.revision_zero_document_v4() END;
    v_project_id := pg_catalog.gen_random_uuid()::text;
    INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
    VALUES (v_project_id, v_actor.institution_id, p_assignment_id, v_actor.user_id)
    ON CONFLICT (assignment_id, institution_id, principal_id) DO NOTHING;
    IF FOUND THEN
      v_document_id := pg_catalog.gen_random_uuid()::text;
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision,
                                     current_content_hash, document_kind)
      VALUES (v_document_id, v_actor.institution_id, v_project_id, v_actor.user_id, 0,
              pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_revision_zero, 'UTF8')), 'hex'),
              v_kind);
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
      SELECT d.id, d.institution_id, 0, d.principal_id, d.current_content_hash
        FROM evidence.document d WHERE d.id = v_document_id;
      INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
      VALUES (v_document_id, v_actor.institution_id, 0, v_revision_zero);
      INSERT INTO evidence.package (
        id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id,
        max_payload_bytes
      ) VALUES (
        pg_catalog.gen_random_uuid()::text, v_actor.institution_id, v_domains[1], v_document_id, v_project_id,
        v_actor.user_id, 'standard-v1', 2097152
      );
    ELSE
      SELECT p.id INTO STRICT v_project_id FROM evidence.project p
       WHERE p.assignment_id = p_assignment_id AND p.institution_id = v_actor.institution_id
         AND p.principal_id = v_actor.user_id;
    END IF;
  END IF;

  RETURN QUERY
  SELECT 'opened'::text, d.id, k.evidence_profile_id, d.current_revision, d.current_content_hash,
         k.head_segment_hash, k.last_sequence_to, c.body
    FROM evidence.document d
    JOIN evidence.package k
      ON k.document_id = d.id AND k.institution_id = d.institution_id AND k.principal_id = d.principal_id
    LEFT JOIN evidence.document_checkpoint c
      ON c.document_id = d.id AND c.institution_id = d.institution_id AND c.revision = d.current_revision
   WHERE d.project_id = v_project_id AND d.institution_id = v_actor.institution_id
     AND d.principal_id = v_actor.user_id
   ORDER BY d.created_at, d.id, k.created_at, k.id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_configured'::text, NULL::text, NULL::text, NULL::bigint, NULL::text, NULL::text,
      NULL::bigint, NULL::text;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION app.evidence_commit_context(p_document_id text, p_client_transaction_id text)
RETURNS TABLE (
  outcome text, evidence_package_id text, institution_id uuid, evidence_domain_id uuid, evidence_profile_id text,
  max_payload_bytes integer, transaction_known boolean,
  current_revision bigint, document_hash text, head_segment_hash text, last_sequence_to bigint,
  document_schema_version integer
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_package evidence.package%ROWTYPE;
  v_document evidence.document%ROWTYPE;
  v_assignment record;
  v_assignment_id uuid;
  v_known boolean;
  v_version integer;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    outcome := 'unauthenticated'; RETURN NEXT; RETURN;
  END IF;
  -- The limits of the columns and of receipt v2: 1 to 256 characters for the
  -- document, 1 to 128 UTF-16 code units for the key, no control characters.
  IF p_document_id IS NULL OR pg_catalog.length(p_document_id) NOT BETWEEN 1 AND 256
     OR p_document_id ~ '[[:cntrl:]]'
     OR p_client_transaction_id IS NULL OR p_client_transaction_id = '' OR p_client_transaction_id ~ '[[:cntrl:]]'
     OR pg_catalog.length(p_client_transaction_id) + (
       SELECT pg_catalog.count(*)
         FROM pg_catalog.regexp_split_to_table(p_client_transaction_id, '') AS codepoint(value)
        WHERE pg_catalog.octet_length(pg_catalog.convert_to(value, 'UTF8')) = 4
     ) > 128 THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;

  SELECT d.* INTO v_document FROM evidence.document d
   WHERE d.id = p_document_id AND d.institution_id = v_actor.institution_id AND d.principal_id = v_actor.user_id;
  IF FOUND THEN
    SELECT k.* INTO v_package FROM evidence.package k
     WHERE k.document_id = v_document.id AND k.institution_id = v_document.institution_id
       AND k.principal_id = v_actor.user_id
     ORDER BY k.created_at, k.id
     LIMIT 1;
  END IF;
  IF FOUND THEN
    SELECT p.assignment_id INTO v_assignment_id FROM evidence.project p
     WHERE p.id = v_package.project_id AND p.institution_id = v_package.institution_id
       AND p.principal_id = v_actor.user_id;
    -- Still an active student of the assignment (same check as the acceptance).
    SELECT * INTO v_assignment FROM app.lock_student_assignment(v_assignment_id);
  END IF;
  IF NOT FOUND THEN
    outcome := 'not_found'; RETURN NEXT; RETURN;
  END IF;

  v_known := EXISTS (
    SELECT 1 FROM evidence.receipt r
     WHERE r.evidence_package_id = v_package.id AND r.institution_id = v_package.institution_id
       AND r.principal_id = v_actor.user_id AND r.client_request_id = p_client_transaction_id
  );
  -- The acceptance's condition for a new acceptance (ADR 5.3 t. 8), with its clock.
  IF NOT v_known AND (NOT v_package.accepts_evidence OR NOT v_assignment.acknowledged
                      OR v_assignment.opens_at > pg_catalog.clock_timestamp()) THEN
    outcome := 'not_accepting'; RETURN NEXT; RETURN;
  END IF;

  -- The version of the work is the schemaVersion of its revision 0 (Ductus
  -- document-schema-v2.md §7 t. 3), read from the checkpoint whose bytes are
  -- the hash recorded for revision 0; any other value, or none, is NULL.
  SELECT CASE evidence.document_object(c.body) -> 'schemaVersion'
           WHEN '1'::jsonb THEN 1 WHEN '2'::jsonb THEN 2 WHEN '3'::jsonb THEN 3 END
    INTO v_version
    FROM evidence.document_checkpoint c
    JOIN evidence.document_revision r
      ON r.document_id = c.document_id AND r.institution_id = c.institution_id AND r.revision = 0
   WHERE c.document_id = v_document.id AND c.institution_id = v_document.institution_id AND c.revision = 0
     AND r.content_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(c.body, 'UTF8')), 'hex');

  outcome := 'ok';
  evidence_package_id := v_package.id;
  institution_id := v_package.institution_id;
  evidence_domain_id := v_package.evidence_domain_id;
  evidence_profile_id := v_package.evidence_profile_id;
  max_payload_bytes := v_package.max_payload_bytes;
  transaction_known := v_known;
  current_revision := v_document.current_revision;
  document_hash := v_document.current_content_hash;
  head_segment_hash := v_package.head_segment_hash;
  last_sequence_to := v_package.last_sequence_to;
  document_schema_version := v_version;
  RETURN NEXT;
END
$$;

CREATE OR REPLACE FUNCTION app.commit_evidence_segment(
  p_evidence_package_id text,
  p_client_request_id text,
  p_expected_revision bigint,
  p_initial_document_hash text,
  p_final_document_hash text,
  p_descriptor jsonb,
  p_payload_sha256 text,
  p_storage_ref text,
  p_snapshot text,
  p_ai_transfer_links jsonb
) RETURNS TABLE (
  outcome text,
  committed_revision bigint,
  receipt_payload text,
  receipt_id uuid,
  signature jsonb,
  current_revision bigint,
  document_hash text,
  head_segment_hash text,
  last_sequence_to bigint
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_actor record;
  v_package evidence.package%ROWTYPE;
  v_project evidence.project%ROWTYPE;
  v_document evidence.document%ROWTYPE;
  v_assignment record;
  v_existing evidence.receipt%ROWTYPE;
  v_previous_receipt uuid;
  v_new_receipt uuid;
  v_revision bigint;
  v_now timestamptz;
  v_accepted_at text;
  v_descriptor record;
  v_receipt jsonb;
  v_receipt_text text;
  v_sequence_from bigint;
  v_sequence_to bigint;
  v_event_count integer;
  v_payload_bytes integer;
  v_links jsonb;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;

  -- Validate scalar RPC arguments before asking the private descriptor helper.
  IF p_evidence_package_id IS NULL OR p_evidence_package_id !~ '^[a-z0-9][a-z0-9_-]{0,127}$'
     OR p_client_request_id IS NULL
     OR pg_catalog.btrim(p_client_request_id,
          ' ' || pg_catalog.chr(9) || pg_catalog.chr(10) || pg_catalog.chr(11) || pg_catalog.chr(12) || pg_catalog.chr(13)
          || pg_catalog.chr(160) || pg_catalog.chr(5760) || pg_catalog.chr(8192) || pg_catalog.chr(8193)
          || pg_catalog.chr(8194) || pg_catalog.chr(8195) || pg_catalog.chr(8196) || pg_catalog.chr(8197)
          || pg_catalog.chr(8198) || pg_catalog.chr(8199) || pg_catalog.chr(8200) || pg_catalog.chr(8201)
          || pg_catalog.chr(8202) || pg_catalog.chr(8232) || pg_catalog.chr(8233) || pg_catalog.chr(8239)
          || pg_catalog.chr(8287) || pg_catalog.chr(12288) || pg_catalog.chr(65279)) = ''
     OR p_client_request_id ~ '[[:cntrl:]]'
     OR length(p_client_request_id) + (
       SELECT count(*)
       FROM pg_catalog.regexp_split_to_table(p_client_request_id, '') AS codepoint(value)
       WHERE pg_catalog.octet_length(pg_catalog.convert_to(value, 'UTF8')) = 4
     ) > 128
     OR p_expected_revision IS NULL OR p_expected_revision < 0 OR p_expected_revision >= 9007199254740991
     OR p_initial_document_hash IS NULL OR p_initial_document_hash !~ '^[0-9a-f]{64}$'
     OR p_final_document_hash IS NULL OR p_final_document_hash !~ '^[0-9a-f]{64}$'
     OR p_payload_sha256 IS NULL OR p_payload_sha256 !~ '^[0-9a-f]{64}$'
     OR p_storage_ref IS NULL OR length(p_storage_ref) NOT BETWEEN 1 AND 2048 OR p_storage_ref ~ '[[:cntrl:]]'
     OR p_snapshot IS NULL OR pg_catalog.octet_length(p_snapshot) NOT BETWEEN 1 AND 2097152 THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  -- The snapshot is the document the segment ends in (4.10 t. 2): its bytes
  -- hash to the final document hash, or nothing is written.
  IF pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_snapshot, 'UTF8')), 'hex') <> p_final_document_hash THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;

  -- v4 (SRV-1809): the AI transfer links the segment's events name. v4 needs
  -- the array, empty when there are none; v2 and v3 carry none. At most
  -- 5000, assistant.ai_transfer_max(), the transfers one document can have.
  IF p_descriptor->>'evidenceSchema' = 'ductus-evidence-segment-v4' THEN
    IF p_ai_transfer_links IS NULL THEN
      outcome := 'invalid'; RETURN NEXT; RETURN;
    END IF;
  ELSIF p_ai_transfer_links IS NOT NULL AND p_ai_transfer_links <> '[]'::jsonb THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  IF p_ai_transfer_links IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(p_ai_transfer_links) <> 'array' THEN
      outcome := 'invalid'; RETURN NEXT; RETURN;
    END IF;
    IF pg_catalog.jsonb_array_length(p_ai_transfer_links) > 5000
       OR EXISTS (
         SELECT 1 FROM pg_catalog.jsonb_array_elements(p_ai_transfer_links) AS l(link)
          WHERE CASE WHEN pg_catalog.jsonb_typeof(l.link) <> 'object' THEN true
                ELSE (SELECT count(*) FROM pg_catalog.jsonb_object_keys(l.link)) <> 2
                  OR pg_catalog.jsonb_typeof(l.link->'aiTransferId') IS DISTINCT FROM 'string'
                  OR pg_catalog.jsonb_typeof(l.link->'aiTransferSha256') IS DISTINCT FROM 'string'
                  OR l.link->>'aiTransferId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
                  OR l.link->>'aiTransferSha256' !~ '^[0-9a-f]{64}$' END
       ) THEN
      outcome := 'invalid'; RETURN NEXT; RETURN;
    END IF;
    -- Normalized and ordered, so a retry compares them by value; NULL if none.
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'aiTransferId', l.link->>'aiTransferId', 'aiTransferSha256', l.link->>'aiTransferSha256')
           ORDER BY l.link->>'aiTransferId')
      INTO v_links FROM pg_catalog.jsonb_array_elements(p_ai_transfer_links) AS l(link);
    IF (SELECT count(DISTINCT l.link->>'aiTransferId') FROM pg_catalog.jsonb_array_elements(p_ai_transfer_links) AS l(link))
       <> pg_catalog.jsonb_array_length(p_ai_transfer_links) THEN
      outcome := 'invalid'; RETURN NEXT; RETURN;
    END IF;
  END IF;

  SELECT * INTO v_descriptor
    -- A v4 descriptor has v3's shape; only the schema name differs.
    FROM evidence.validate_segment_descriptor_v2(
           CASE WHEN p_descriptor->>'evidenceSchema' = 'ductus-evidence-segment-v4'
                THEN pg_catalog.jsonb_set(p_descriptor, '{evidenceSchema}', '"ductus-evidence-segment-v3"')
                ELSE p_descriptor END,
           p_payload_sha256);
  IF NOT FOUND THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  v_sequence_from := v_descriptor.sequence_from;
  v_sequence_to := v_descriptor.sequence_to;
  v_event_count := v_descriptor.event_count;
  v_payload_bytes := v_descriptor.payload_bytes;
  -- The app is authorized for this specific student assignment before any
  -- idempotency lookup. Rows are locked in one fixed order: package,
  -- assignment, membership, document; this serializes concurrent reserves and
  -- holds the authority rows until commit, in the demo through the signature.
  SELECT p.* INTO v_package
    FROM evidence.package p
   WHERE p.id = p_evidence_package_id AND p.institution_id = v_actor.institution_id
     AND p.principal_id = v_actor.user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;
  SELECT pr.* INTO v_project
    FROM evidence.project pr
   WHERE pr.id = v_package.project_id AND pr.institution_id = v_package.institution_id;
  IF NOT FOUND OR v_project.principal_id <> v_actor.user_id THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;
  SELECT * INTO v_assignment FROM app.lock_student_assignment(v_project.assignment_id);
  IF NOT FOUND THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;
  IF p_descriptor->>'evidencePackageId' <> v_package.id
     OR p_descriptor->>'documentId' <> v_package.document_id
     OR p_descriptor->>'evidenceProfileId' <> v_package.evidence_profile_id THEN
    outcome := 'context_mismatch'; RETURN NEXT; RETURN;
  END IF;

  SELECT d.* INTO v_document
    FROM evidence.document d
   WHERE d.id = v_package.document_id AND d.institution_id = v_package.institution_id
     AND d.principal_id = v_actor.user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    outcome := 'unauthorized'; RETURN NEXT; RETURN;
  END IF;

  -- t. 8: the authoritative idempotency check. A known key writes nothing.
  SELECT r.* INTO v_existing
    FROM evidence.receipt r
   WHERE r.evidence_package_id = v_package.id
     AND r.institution_id = v_package.institution_id
     AND r.principal_id = v_actor.user_id
     AND r.client_request_id = p_client_request_id;
  IF FOUND THEN
    IF v_existing.descriptor <> p_descriptor THEN
      outcome := 'idempotency_conflict';
    ELSIF (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'aiTransferId', t.ai_transfer_id::text, 'aiTransferSha256', t.ai_transfer_sha256)
                  ORDER BY t.ai_transfer_id::text)
             FROM evidence.segment_ai_transfer t
            WHERE t.segment_id = v_existing.segment_id AND t.evidence_package_id = v_existing.evidence_package_id
              AND t.institution_id = v_existing.institution_id) IS DISTINCT FROM v_links THEN
      outcome := 'idempotency_conflict';
    ELSIF v_existing.payload_sha256 <> p_payload_sha256 OR v_existing.segment_id <> p_descriptor->>'segmentId'
          OR v_existing.evidence_package_id <> p_evidence_package_id THEN
      outcome := 'invalid';
    ELSIF NOT evidence.acceptance_retry_matches(v_existing.id, v_document.id, v_actor.user_id, p_expected_revision, p_initial_document_hash, p_final_document_hash, p_storage_ref) THEN
      outcome := 'idempotency_conflict';
    ELSE
      outcome := CASE v_existing.status WHEN 'signed' THEN 'duplicate_signed' ELSE 'duplicate_pending' END;
      committed_revision := (v_existing.receipt_payload::jsonb->>'revision')::bigint;
      receipt_payload := v_existing.receipt_payload;
      receipt_id := v_existing.id;
      signature := v_existing.signature;
    END IF;
    RETURN NEXT; RETURN;
  END IF;

  -- New acceptance only (ADR 5.3 t. 8, PRODUCT 6 S3): the locked current
  -- version must be acknowledged by the student and open.
  IF NOT v_package.accepts_evidence OR NOT v_assignment.acknowledged
     OR v_assignment.opens_at > pg_catalog.clock_timestamp() THEN
    outcome := 'not_accepting'; RETURN NEXT; RETURN;
  END IF;
  IF v_payload_bytes > v_package.max_payload_bytes THEN
    outcome := 'too_large'; RETURN NEXT; RETURN;
  END IF;
  -- t. 9 to 12, in this order. A sequence going back is never a conflict.
  IF v_document.current_revision <> p_expected_revision THEN
    outcome := 'stale_base';
  ELSIF p_descriptor->>'predecessorSegmentHash' IS DISTINCT FROM v_package.head_segment_hash THEN
    outcome := 'chain_conflict';
  ELSIF v_sequence_from <= v_package.last_sequence_to THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  ELSIF v_sequence_from <> v_package.last_sequence_to + 1
        OR v_document.current_content_hash <> p_initial_document_hash THEN
    outcome := 'not_continuous';
  END IF;
  IF outcome IS NOT NULL THEN
    current_revision := v_document.current_revision;
    document_hash := v_document.current_content_hash;
    head_segment_hash := v_package.head_segment_hash;
    last_sequence_to := v_package.last_sequence_to;
    RETURN NEXT; RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM evidence.segment s
     WHERE s.evidence_package_id = v_package.id AND s.institution_id = v_package.institution_id
       AND s.id = p_descriptor->>'segmentId'
  ) THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  -- Each link names this student's record for this document with its hash,
  -- and a record not yet bound to a segment; one answer otherwise (C7).
  IF EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(COALESCE(v_links, '[]'::jsonb)) AS l(link)
     WHERE assistant.ai_transfer_link_sha256((l.link->>'aiTransferId')::uuid, v_package.institution_id,
             v_actor.user_id, v_document.id) IS DISTINCT FROM l.link->>'aiTransferSha256'
        OR EXISTS (SELECT 1 FROM evidence.segment_ai_transfer t
                    WHERE t.ai_transfer_id = (l.link->>'aiTransferId')::uuid)
  ) THEN
    outcome := 'invalid'; RETURN NEXT; RETURN;
  END IF;

  v_revision := v_document.current_revision + 1;
  v_previous_receipt := v_package.head_receipt_id;
  v_new_receipt := gen_random_uuid();
  v_now := clock_timestamp();
  v_accepted_at := pg_catalog.to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00.000"Z"');

  -- The document row is locked, so the guarded update always finds it.
  UPDATE evidence.document
     SET current_revision = v_revision, current_content_hash = p_final_document_hash
   WHERE id = v_document.id AND institution_id = v_document.institution_id
     AND current_revision = p_expected_revision AND current_content_hash = p_initial_document_hash;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'evidence document changed under its lock' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO evidence.document_revision (
    document_id, institution_id, revision, base_revision, principal_id, content_hash, created_at
  ) VALUES (
    v_document.id, v_document.institution_id, v_revision, p_expected_revision,
    v_actor.user_id, p_final_document_hash, v_now
  );
  -- The checkpoint's own key ties its hash to this revision (20261019150000).
  INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body)
  VALUES (v_document.id, v_document.institution_id, v_revision, p_snapshot);

  INSERT INTO evidence.segment (
    id, evidence_package_id, institution_id, document_id, principal_id, session_id,
    sequence_from, sequence_to, event_count, descriptor, segment_hash, payload_bytes,
    storage_ref, accepted_at
  ) VALUES (
    p_descriptor->>'segmentId', v_package.id, v_package.institution_id, v_document.id,
    v_actor.user_id, p_descriptor->>'sessionId', v_sequence_from, v_sequence_to,
    v_event_count, p_descriptor, p_payload_sha256, v_payload_bytes, p_storage_ref, v_now
  );
  INSERT INTO evidence.segment_ai_transfer (
    segment_id, evidence_package_id, institution_id, principal_id, ai_transfer_id, ai_transfer_sha256
  )
  SELECT p_descriptor->>'segmentId', v_package.id, v_package.institution_id, v_actor.user_id,
         (l.link->>'aiTransferId')::uuid, l.link->>'aiTransferSha256'
    FROM pg_catalog.jsonb_array_elements(COALESCE(v_links, '[]'::jsonb)) AS l(link);

  v_receipt := pg_catalog.jsonb_build_object(
    'receiptSchema', 'ductus-evidence-receipt-v2',
    'receiptId', v_new_receipt::text,
    'evidencePackageId', v_package.id,
    'documentId', v_document.id,
    'sessionId', p_descriptor->>'sessionId',
    'segmentId', p_descriptor->>'segmentId',
    'segmentHash', p_payload_sha256,
    'predecessorSegmentHash', v_package.head_segment_hash,
    'previousReceiptId', v_previous_receipt::text,
    'evidenceSchema', p_descriptor->>'evidenceSchema',
    'evidenceProfileId', v_package.evidence_profile_id,
    'sequenceFrom', v_sequence_from,
    'sequenceTo', v_sequence_to,
    'eventCount', v_event_count,
    'payloadBytes', v_payload_bytes,
    'acceptedAt', v_accepted_at,
    'revision', v_revision,
    'clientTransactionId', p_client_request_id,
    'evidenceDomainId', v_package.evidence_domain_id::text,
    'principalId', v_actor.user_id::text
  );
  v_receipt_text := evidence.canonical_receipt_v2(v_receipt);

  INSERT INTO evidence.receipt (
    id, evidence_package_id, institution_id, evidence_domain_id, segment_id, principal_id,
    client_request_id, previous_receipt_id, payload_sha256, descriptor, receipt_payload, status
  ) VALUES (
    v_new_receipt, v_package.id, v_package.institution_id, v_package.evidence_domain_id,
    p_descriptor->>'segmentId', v_actor.user_id, p_client_request_id, v_previous_receipt,
    p_payload_sha256, p_descriptor, v_receipt_text, 'pending_signature'
  );

  UPDATE evidence.package
     SET head_segment_hash = p_payload_sha256,
         head_receipt_id = v_new_receipt,
         last_sequence_to = v_sequence_to
   WHERE id = v_package.id AND institution_id = v_package.institution_id;

  outcome := 'reserved';
  committed_revision := v_revision;
  receipt_payload := v_receipt_text;
  receipt_id := v_new_receipt;
  RETURN NEXT;
END
$$;

CREATE OR REPLACE FUNCTION app.attach_receipt_signature(
  p_receipt_id uuid, p_payload_digest_sha256 text, p_signature jsonb
) RETURNS TABLE (outcome text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_receipt record;
  v_key evidence.signing_key%ROWTYPE;
  v_accepted_at timestamptz;
BEGIN
  SELECT * INTO v_actor FROM app.current_actor();
  IF v_actor.user_id IS NULL OR v_actor.institution_id IS NULL THEN
    RETURN QUERY SELECT 'unauthorized'::text; RETURN;
  END IF;
  -- One check per statement, so no part runs on a value of the wrong type.
  IF p_receipt_id IS NULL OR p_payload_digest_sha256 IS NULL OR p_payload_digest_sha256 !~ '^[0-9a-f]{64}$'
     OR p_signature IS NULL OR pg_catalog.jsonb_typeof(p_signature) <> 'object' THEN
    RETURN QUERY SELECT 'invalid'::text; RETURN;
  END IF;
  -- The envelope of the receipt verifier: exactly these keys, Ed25519, raw,
  -- and 64 signature bytes in canonical unpadded base64url.
  IF (SELECT pg_catalog.array_agg(k ORDER BY k COLLATE "C") FROM pg_catalog.jsonb_object_keys(p_signature) AS k)
     IS DISTINCT FROM ARRAY['algorithm', 'keyId', 'keyVersion', 'signatureBase64Url', 'signatureEncoding'] THEN
    RETURN QUERY SELECT 'invalid'::text; RETURN;
  END IF;
  IF p_signature->'algorithm' <> '"Ed25519"'::jsonb OR p_signature->'signatureEncoding' <> '"raw"'::jsonb
     OR pg_catalog.jsonb_typeof(p_signature->'keyId') <> 'string'
     OR pg_catalog.jsonb_typeof(p_signature->'keyVersion') <> 'string'
     OR pg_catalog.jsonb_typeof(p_signature->'signatureBase64Url') <> 'string'
     OR (p_signature->>'signatureBase64Url') !~ '^[A-Za-z0-9_-]{85}[AQgw]$' THEN
    RETURN QUERY SELECT 'invalid'::text; RETURN;
  END IF;

  SELECT r.id, r.institution_id, r.evidence_domain_id, r.status, r.receipt_payload, r.xmin AS written_by
    INTO v_receipt
    FROM evidence.receipt r
   WHERE r.id = p_receipt_id AND r.institution_id = v_actor.institution_id AND r.principal_id = v_actor.user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text; RETURN;
  END IF;
  IF v_receipt.status <> 'pending_signature' THEN
    RETURN QUERY SELECT 'already_signed'::text; RETURN;
  END IF;
  IF NOT evidence.inserted_by_current_transaction(v_receipt.written_by) THEN
    RETURN QUERY SELECT 'other_transaction'::text; RETURN;
  END IF;
  IF pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_receipt.receipt_payload, 'UTF8')), 'hex')
     <> p_payload_digest_sha256 THEN
    RETURN QUERY SELECT 'digest_mismatch'::text; RETURN;
  END IF;

  -- Held until commit, so a revocation waits for this signature.
  SELECT k.* INTO v_key FROM evidence.signing_key k WHERE k.key_id = p_signature->>'keyId' FOR SHARE;
  IF NOT FOUND OR v_key.key_version <> p_signature->>'keyVersion' THEN
    RETURN QUERY SELECT 'key_unknown'::text; RETURN;
  END IF;
  IF v_key.algorithm <> 'Ed25519' OR v_key.purpose <> 'receipt'
     OR v_key.evidence_domain_id <> v_receipt.evidence_domain_id OR v_key.institution_id <> v_receipt.institution_id THEN
    RETURN QUERY SELECT 'key_scope'::text; RETURN;
  END IF;
  IF v_key.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'key_revoked'::text; RETURN;
  END IF;
  v_accepted_at := (v_receipt.receipt_payload::jsonb->>'acceptedAt')::timestamptz;
  IF pg_catalog.clock_timestamp() < v_key.valid_from
     OR (v_key.valid_to IS NOT NULL AND v_accepted_at >= v_key.valid_to) THEN
    RETURN QUERY SELECT 'key_not_valid'::text; RETURN;
  END IF;

  UPDATE evidence.receipt
     SET status = 'signed', signature = p_signature, key_id = v_key.key_id
   WHERE id = v_receipt.id AND institution_id = v_receipt.institution_id;
  RETURN QUERY SELECT 'signed'::text;
END
$$;
DO $$
DECLARE
  v_def text;
  v_new text := E'  -- NF-S-TIM-DOK-SRV-2: a work of an assignment with a shared document.\n'
    '  IF coalesce(evidence.team_submission_refused(p_document_id, v_actor.institution_id, v_actor.user_id), false) THEN\n'
    '    RETURN QUERY SELECT ''unauthorized''::text, NULL::uuid, NULL::timestamptz, NULL::bigint, NULL::integer;\n'
    '    RETURN;\n'
    '  END IF;\n';
BEGIN
  v_def := pg_catalog.pg_get_functiondef('app.request_submission(text,bigint)'::regprocedure);
  EXECUTE pg_catalog.replace(v_def, v_new, '');
END
$$;
REVOKE ALL ON FUNCTION app.request_submission(text, bigint) FROM PUBLIC;
DROP FUNCTION evidence.team_submission_refused(text, uuid, uuid);
DROP FUNCTION evidence.team_member_writes(text, uuid, uuid);
DROP FUNCTION app.team_document_segment_authors(uuid, uuid);
ALTER POLICY evidence_document_read ON evidence.document
  USING ((institution_id, principal_id) = (
    SELECT (actor_row.actor).institution_id, (actor_row.actor).user_id
    FROM (SELECT app.current_actor() AS actor OFFSET 0) AS actor_row
  ));
ALTER POLICY evidence_revision_read ON evidence.document_revision
  USING ((institution_id, principal_id) = (
    SELECT (actor_row.actor).institution_id, (actor_row.actor).user_id
    FROM (SELECT app.current_actor() AS actor OFFSET 0) AS actor_row
  ));
ALTER POLICY evidence_package_read ON evidence.package
  USING ((institution_id, principal_id) = (
    SELECT (actor_row.actor).institution_id, (actor_row.actor).user_id
    FROM (SELECT app.current_actor() AS actor OFFSET 0) AS actor_row
  ));
ALTER POLICY evidence_segment_read ON evidence.segment
  USING ((institution_id, principal_id) = (
    SELECT (actor_row.actor).institution_id, (actor_row.actor).user_id
    FROM (SELECT app.current_actor() AS actor OFFSET 0) AS actor_row
  ));
ALTER POLICY evidence_receipt_read ON evidence.receipt
  USING ((institution_id, principal_id) = (
    SELECT (actor_row.actor).institution_id, (actor_row.actor).user_id
    FROM (SELECT app.current_actor() AS actor OFFSET 0) AS actor_row
  ));
DROP FUNCTION app.evidence_visible_keys(text, text);
DROP FUNCTION app.team_document_team(uuid, uuid);
DROP TRIGGER segment_team_member ON evidence.segment;
DROP FUNCTION evidence.guard_team_segment();
DROP TABLE evidence.segment_author;
DROP TABLE evidence.team_document;

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.lock_team_document(uuid);
DROP FUNCTION app.actor_shared_document_teams();
DROP FUNCTION app.shared_document_team_of(uuid, uuid);

RESET ROLE;
SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA evidence, app FROM ductus_evidence;
REVOKE CREATE ON SCHEMA app, collaboration, institution, assistant FROM ductus_identity;
