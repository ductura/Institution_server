-- migrate:up
-- LTI13-SRV (Ductus#2077; Daniel 18 Dec 2026 "Može da"): Ductura as an LTI 1.3
-- Advantage tool for Merlin and Moodle. The protocol lives in
-- server/external/lti13 (launch, Deep Linking, AGS, NRPS); this migration keeps
-- what the protocol must remember between requests, and the links a teacher
-- makes. The platform registrations and the tool's key are configuration and
-- secrets of the server (§6), never rows.
--
-- A launch NEVER opens a session (D-09: a person signs in only through
-- AAI@EduHr) and never grants access (C-23: access comes from the relation).
-- A verified launch waits, for ten minutes, for the person to sign in through
-- AAI@EduHr; only then is it claimed by that account, and only then is the
-- platform's user id linked to the account. The link is made only when the id
-- token names the same AAI@EduHr person as the account (its
-- hrEduPersonUniqueID, sent by the platform in the claim its registration
-- names).
--
--   institution.lti_launch          one row per launch: the attempt (the hash of
--                                   its single-use state, the nonce, the
--                                   registration, the target, the expiry),
--                                   then what the verified id token said (the
--                                   hash of a single-use handle, the message
--                                   type, the deployment, the platform's user
--                                   id, the AAI@EduHr identity it names, the
--                                   role it claims, the context, the
--                                   resource link and the service endpoints),
--                                   then who claimed it after the AAI@EduHr
--                                   login. Removed after one day.
--   institution.lti_account_link    the platform's user id (scoped to its
--                                   issuer) and the account that claimed a
--                                   launch with it: one each way.
--   institution.lti_resource_link   a resource link of a platform and the
--                                   assignment its teacher linked it to, with
--                                   the line item (AGS) and the membership
--                                   list (NRPS) the platform named.
--   audit.lti_score_event           one row per platform a score goes to: who
--                                   sends whose score of which assignment to
--                                   which platform, when, written BEFORE the
--                                   score is sent, in its own transaction; then,
--                                   once, its outcome (sent, refused, unknown:
--                                   no answer or a time-out, the platform may
--                                   hold it). Never removed. No score: Ductura
--                                   keeps no grade (PG-10).
--
-- Only through the RPCs. The tables belong to the identity role with forced RLS
-- and no privilege for any other role.
--
--   app.lti_attempt_put       no session: the attempt of a login initiation
--   app.lti_attempt_take      no session: takes an attempt once
--   app.lti_launch_record     no session: what the verified token said
--   app.lti_launch_claim      the signed-in account claims a launch once
--   app.lti_link_resource     a teacher of the assignment links the resource
--   app.lti_deep_link_target  a teacher of the assignment answers a Deep
--                             Linking request once
--   app.lti_score_begin       a teacher of the assignment starts sending a
--                             score: the targets, each with its pending event
--   app.lti_score_outcome     the same teacher records one target's outcome
--   app.lti_members_target    a teacher of the assignment reads the list
--
-- Errors carry no input: ZD401 no session; ZD404 for every refusal (no relation,
-- another's launch, an unknown, expired or used launch, an assignment of another
-- teacher); ZD409 a launch that names another AAI@EduHr person (or none), a
-- platform user id linked to another account, or a resource link of another
-- teacher's assignment; ZD422 invalid input.
SET LOCAL ROLE ductus_migrator;
-- Only while this migration runs; revoked at the end.
GRANT CREATE ON SCHEMA institution, app, audit TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE TABLE institution.lti_launch (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The institution of the account that claimed it; none before (U1: no
  -- function takes the institution from its caller, and a launch has no
  -- caller until the claim).
  institution_id uuid REFERENCES identity.institution (id),
  -- The attempt (startLaunch). The state itself never reaches the database.
  state_sha256 bytea NOT NULL UNIQUE CHECK (octet_length(state_sha256) = 32),
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{43}$'),
  issuer text NOT NULL CHECK (char_length(issuer) BETWEEN 1 AND 2048 AND issuer !~ '[[:cntrl:]]'),
  client_id text NOT NULL CHECK (char_length(client_id) BETWEEN 1 AND 255 AND client_id !~ '[[:cntrl:]]'),
  target_link_uri text NOT NULL
    CHECK (char_length(target_link_uri) BETWEEN 1 AND 2048 AND target_link_uri !~ '[[:cntrl:]]'),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  taken_at timestamptz,
  -- The verified id token (finishLaunch). The handle itself never reaches the database.
  handle_sha256 bytea UNIQUE CHECK (octet_length(handle_sha256) = 32),
  verified_at timestamptz,
  message_type text CHECK (message_type IN ('resource_link', 'deep_linking')),
  deployment_id text CHECK (char_length(deployment_id) BETWEEN 1 AND 255 AND deployment_id !~ '[[:cntrl:]]'),
  platform_user_id text
    CHECK (char_length(platform_user_id) BETWEEN 1 AND 255 AND platform_user_id !~ '[[:cntrl:]]'),
  -- The AAI@EduHr identity (hrEduPersonUniqueID) the id token names, from the
  -- claim the registration names; null when the token names none, and then
  -- the launch is never claimed.
  platform_aai_id text
    CHECK (char_length(platform_aai_id) BETWEEN 1 AND 255 AND platform_aai_id !~ '[[:cntrl:]]'),
  lti_role text CHECK (lti_role IN ('teacher', 'student', 'other')),
  context_id text CHECK (char_length(context_id) BETWEEN 1 AND 255 AND context_id !~ '[[:cntrl:]]'),
  context_title text CHECK (char_length(context_title) BETWEEN 1 AND 255 AND context_title !~ '[[:cntrl:]]'),
  resource_link_id text
    CHECK (char_length(resource_link_id) BETWEEN 1 AND 255 AND resource_link_id !~ '[[:cntrl:]]'),
  deep_link_return_url text
    CHECK (char_length(deep_link_return_url) BETWEEN 9 AND 2048 AND deep_link_return_url ~ '^https://'
           AND deep_link_return_url !~ '[[:cntrl:]]'),
  deep_link_data text CHECK (char_length(deep_link_data) BETWEEN 1 AND 1024 AND deep_link_data !~ '[[:cntrl:]]'),
  -- Only when the launch granted the score scope (AGS) or named a list (NRPS).
  lineitem_url text
    CHECK (char_length(lineitem_url) BETWEEN 9 AND 2048 AND lineitem_url ~ '^https://' AND lineitem_url !~ '[[:cntrl:]]'),
  memberships_url text
    CHECK (char_length(memberships_url) BETWEEN 9 AND 2048 AND memberships_url ~ '^https://'
           AND memberships_url !~ '[[:cntrl:]]'),
  -- The AAI@EduHr account that claimed it.
  claimed_by uuid,
  claimed_at timestamptz,
  deep_link_used_at timestamptz,
  FOREIGN KEY (claimed_by, institution_id) REFERENCES identity.user_account (id, institution_id),
  CHECK (expires_at > created_at),
  CHECK ((verified_at IS NULL) = (handle_sha256 IS NULL)),
  CHECK (verified_at IS NULL OR (taken_at IS NOT NULL AND message_type IS NOT NULL AND deployment_id IS NOT NULL
                                 AND platform_user_id IS NOT NULL AND lti_role IS NOT NULL)),
  CHECK (message_type IS DISTINCT FROM 'resource_link' OR resource_link_id IS NOT NULL),
  CHECK (message_type IS DISTINCT FROM 'deep_linking' OR deep_link_return_url IS NOT NULL),
  CHECK ((claimed_by IS NULL) = (claimed_at IS NULL)),
  CHECK ((claimed_by IS NULL) = (institution_id IS NULL)),
  CHECK (claimed_at IS NULL OR verified_at IS NOT NULL),
  CHECK (deep_link_used_at IS NULL OR (claimed_at IS NOT NULL AND message_type = 'deep_linking'))
);
CREATE INDEX lti_launch_created_idx ON institution.lti_launch (created_at);
CREATE INDEX lti_launch_claimed_by_idx ON institution.lti_launch (claimed_by, institution_id);

CREATE TABLE institution.lti_account_link (
  institution_id uuid NOT NULL,
  issuer text NOT NULL CHECK (char_length(issuer) BETWEEN 1 AND 2048 AND issuer !~ '[[:cntrl:]]'),
  platform_user_id text NOT NULL
    CHECK (char_length(platform_user_id) BETWEEN 1 AND 255 AND platform_user_id !~ '[[:cntrl:]]'),
  user_id uuid NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (institution_id, issuer, platform_user_id),
  UNIQUE (institution_id, issuer, user_id),
  FOREIGN KEY (user_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX lti_account_link_user_idx ON institution.lti_account_link (user_id, institution_id);

CREATE TABLE institution.lti_resource_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL,
  issuer text NOT NULL CHECK (char_length(issuer) BETWEEN 1 AND 2048 AND issuer !~ '[[:cntrl:]]'),
  client_id text NOT NULL CHECK (char_length(client_id) BETWEEN 1 AND 255 AND client_id !~ '[[:cntrl:]]'),
  deployment_id text NOT NULL
    CHECK (char_length(deployment_id) BETWEEN 1 AND 255 AND deployment_id !~ '[[:cntrl:]]'),
  resource_link_id text NOT NULL
    CHECK (char_length(resource_link_id) BETWEEN 1 AND 255 AND resource_link_id !~ '[[:cntrl:]]'),
  assignment_id uuid NOT NULL,
  lineitem_url text
    CHECK (char_length(lineitem_url) BETWEEN 9 AND 2048 AND lineitem_url ~ '^https://' AND lineitem_url !~ '[[:cntrl:]]'),
  memberships_url text
    CHECK (char_length(memberships_url) BETWEEN 9 AND 2048 AND memberships_url ~ '^https://'
           AND memberships_url !~ '[[:cntrl:]]'),
  linked_by uuid NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (institution_id, issuer, deployment_id, resource_link_id),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (linked_by, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX lti_resource_link_assignment_idx ON institution.lti_resource_link (assignment_id, institution_id);
CREATE INDEX lti_resource_link_linked_by_idx ON institution.lti_resource_link (linked_by, institution_id);

CREATE TABLE audit.lti_score_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES identity.institution (id),
  assignment_id uuid NOT NULL,
  student_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  issuer text NOT NULL CHECK (char_length(issuer) BETWEEN 1 AND 2048 AND issuer !~ '[[:cntrl:]]'),
  client_id text NOT NULL CHECK (char_length(client_id) BETWEEN 1 AND 255 AND client_id !~ '[[:cntrl:]]'),
  occurred_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'sent', 'refused', 'unknown')),
  decided_at timestamptz,
  CHECK ((outcome = 'pending') = (decided_at IS NULL)),
  FOREIGN KEY (assignment_id, institution_id) REFERENCES institution.assignment (id, institution_id),
  FOREIGN KEY (student_id, institution_id) REFERENCES identity.user_account (id, institution_id),
  FOREIGN KEY (actor_id, institution_id) REFERENCES identity.user_account (id, institution_id)
);
CREATE INDEX lti_score_event_assignment_idx
  ON audit.lti_score_event (institution_id, assignment_id, occurred_at);
CREATE INDEX lti_score_event_student_idx ON audit.lti_score_event (student_id, institution_id);
CREATE INDEX lti_score_event_actor_idx ON audit.lti_score_event (actor_id, institution_id);
-- An event changes only once: its outcome, from pending to final, with when.
CREATE FUNCTION audit.refuse_lti_score_event_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_LEVEL = 'ROW' AND TG_OP = 'UPDATE' AND OLD.outcome = 'pending' AND NEW.outcome <> 'pending'
     AND NEW.decided_at IS NOT NULL
     AND (NEW.id, NEW.institution_id, NEW.assignment_id, NEW.student_id, NEW.actor_id, NEW.issuer,
          NEW.client_id, NEW.occurred_at)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.institution_id, OLD.assignment_id, OLD.student_id, OLD.actor_id, OLD.issuer,
          OLD.client_id, OLD.occurred_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'lti score event is append-only' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER lti_score_event_append_only BEFORE UPDATE OR DELETE ON audit.lti_score_event
  FOR EACH ROW EXECUTE FUNCTION audit.refuse_lti_score_event_change();
CREATE TRIGGER lti_score_event_no_truncate BEFORE TRUNCATE ON audit.lti_score_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit.refuse_lti_score_event_change();

-- As every institution table: forced RLS and only the owner's policy, so no
-- other role reads or writes a row; the application only through the RPCs.
ALTER TABLE institution.lti_launch ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.lti_launch FORCE ROW LEVEL SECURITY;
CREATE POLICY lti_launch_owner ON institution.lti_launch
  TO ductus_identity USING (true) WITH CHECK (true);
ALTER TABLE institution.lti_account_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.lti_account_link FORCE ROW LEVEL SECURITY;
CREATE POLICY lti_account_link_owner ON institution.lti_account_link
  TO ductus_identity USING (true) WITH CHECK (true);
ALTER TABLE institution.lti_resource_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution.lti_resource_link FORCE ROW LEVEL SECURITY;
CREATE POLICY lti_resource_link_owner ON institution.lti_resource_link
  TO ductus_identity USING (true) WITH CHECK (true);
ALTER TABLE audit.lti_score_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.lti_score_event FORCE ROW LEVEL SECURITY;
CREATE POLICY lti_score_event_owner ON audit.lti_score_event
  TO ductus_identity USING (true) WITH CHECK (true);

-- A launch moves only forward (taken, verified, claimed, deep link used) and
-- what it once held never changes; a row goes only once it is a day old.
CREATE FUNCTION institution.refuse_lti_launch_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_LEVEL = 'ROW' AND TG_OP = 'DELETE' THEN
    IF OLD.created_at < statement_timestamp() - interval '1 day' THEN
      RETURN OLD;
    END IF;
  ELSIF TG_LEVEL = 'ROW' AND TG_OP = 'UPDATE' THEN
    IF (NEW.id, NEW.state_sha256, NEW.nonce, NEW.issuer, NEW.client_id,
        NEW.target_link_uri, NEW.created_at, NEW.expires_at)
       IS NOT DISTINCT FROM
       (OLD.id, OLD.state_sha256, OLD.nonce, OLD.issuer, OLD.client_id,
        OLD.target_link_uri, OLD.created_at, OLD.expires_at)
       AND (OLD.taken_at IS NULL OR NEW.taken_at IS NOT DISTINCT FROM OLD.taken_at)
       AND (OLD.verified_at IS NULL
            OR (NEW.handle_sha256, NEW.verified_at, NEW.message_type, NEW.deployment_id,
                NEW.platform_user_id, NEW.platform_aai_id, NEW.lti_role, NEW.context_id, NEW.context_title,
                NEW.resource_link_id, NEW.deep_link_return_url, NEW.deep_link_data,
                NEW.lineitem_url, NEW.memberships_url)
               IS NOT DISTINCT FROM
               (OLD.handle_sha256, OLD.verified_at, OLD.message_type, OLD.deployment_id,
                OLD.platform_user_id, OLD.platform_aai_id, OLD.lti_role, OLD.context_id, OLD.context_title,
                OLD.resource_link_id, OLD.deep_link_return_url, OLD.deep_link_data,
                OLD.lineitem_url, OLD.memberships_url))
       AND (OLD.claimed_at IS NULL
            OR (NEW.claimed_by, NEW.claimed_at, NEW.institution_id)
               IS NOT DISTINCT FROM (OLD.claimed_by, OLD.claimed_at, OLD.institution_id))
       AND (OLD.deep_link_used_at IS NULL OR NEW.deep_link_used_at IS NOT DISTINCT FROM OLD.deep_link_used_at) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'lti launch is fixed' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER lti_launch_fixed BEFORE UPDATE OR DELETE ON institution.lti_launch
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_lti_launch_change();
CREATE TRIGGER lti_launch_no_truncate BEFORE TRUNCATE ON institution.lti_launch
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_lti_launch_change();

-- An account link is never rewritten or removed by the application.
CREATE FUNCTION institution.refuse_lti_account_link_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'lti account link is fixed' USING ERRCODE = 'ZD409';
END
$$;
CREATE TRIGGER lti_account_link_fixed BEFORE UPDATE OR DELETE ON institution.lti_account_link
  FOR EACH ROW EXECUTE FUNCTION institution.refuse_lti_account_link_change();
CREATE TRIGGER lti_account_link_no_truncate BEFORE TRUNCATE ON institution.lti_account_link
  FOR EACH STATEMENT EXECUTE FUNCTION institution.refuse_lti_account_link_change();

-- The limits, named once (server/external/lti13 and server/contracts/routes/lti13.ts hold the same).
CREATE FUNCTION institution.lti_attempt_lifetime() RETURNS interval
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT interval '5 minutes' $$;
CREATE FUNCTION institution.lti_claim_window() RETURNS interval
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT interval '10 minutes' $$;
CREATE FUNCTION institution.lti_teacher_window() RETURNS interval
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT interval '1 hour' $$;

-- No session: the server, after it found the registration (its configuration),
-- keeps the attempt of a login initiation. Rows older than a day go here.
CREATE FUNCTION app.lti_attempt_put(p_state_sha256 bytea, p_nonce text,
  p_issuer text, p_client_id text, p_target_link_uri text)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_expires timestamptz := statement_timestamp() + institution.lti_attempt_lifetime();
BEGIN
  IF p_state_sha256 IS NULL OR octet_length(p_state_sha256) <> 32
     OR p_nonce IS NULL OR p_nonce !~ '^[A-Za-z0-9_-]{43}$'
     OR p_issuer IS NULL OR char_length(p_issuer) NOT BETWEEN 1 AND 2048
     OR p_client_id IS NULL OR char_length(p_client_id) NOT BETWEEN 1 AND 255
     OR p_target_link_uri IS NULL OR char_length(p_target_link_uri) NOT BETWEEN 1 AND 2048 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  DELETE FROM institution.lti_launch l WHERE l.created_at < statement_timestamp() - interval '1 day';
  INSERT INTO institution.lti_launch (state_sha256, nonce, issuer, client_id, target_link_uri, expires_at)
  VALUES (p_state_sha256, p_nonce, p_issuer, p_client_id, p_target_link_uri, v_expires);
  RETURN v_expires;
END
$$;

-- No session: takes the attempt behind a state once. A second take, an unknown
-- or an expired state answers no row.
CREATE FUNCTION app.lti_attempt_take(p_state_sha256 bytea)
RETURNS TABLE (nonce text, issuer text, client_id text, target_link_uri text, expires_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_state_sha256 IS NULL OR octet_length(p_state_sha256) <> 32 THEN
    RETURN;
  END IF;
  RETURN QUERY
  UPDATE institution.lti_launch l SET taken_at = statement_timestamp()
   WHERE l.state_sha256 = p_state_sha256 AND l.taken_at IS NULL AND l.expires_at > statement_timestamp()
  RETURNING l.nonce, l.issuer, l.client_id, l.target_link_uri, l.expires_at;
END
$$;

-- No session: what the verified id token of a taken attempt said, exactly
-- {messageType, deploymentId, platformUserId, platformAaiId, ltiRole, contextId,
-- contextTitle, resourceLinkId, deepLinkReturnUrl, deepLinkData, lineitemUrl,
-- membershipsUrl} (platformAaiId and the last seven may be null). Only once, and only within the attempt's life.
CREATE FUNCTION app.lti_launch_record(p_state_sha256 bytea, p_handle_sha256 bytea, p_claims jsonb)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_keys text;
BEGIN
  IF p_state_sha256 IS NULL OR octet_length(p_state_sha256) <> 32
     OR p_handle_sha256 IS NULL OR octet_length(p_handle_sha256) <> 32
     OR p_claims IS NULL OR jsonb_typeof(p_claims) <> 'object' THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT string_agg(k, ',' ORDER BY k) INTO v_keys FROM jsonb_object_keys(p_claims) k;
  IF v_keys IS DISTINCT FROM 'contextId,contextTitle,deepLinkData,deepLinkReturnUrl,deploymentId,lineitemUrl,ltiRole,membershipsUrl,messageType,platformAaiId,platformUserId,resourceLinkId'
     OR EXISTS (SELECT 1 FROM jsonb_each(p_claims) e WHERE jsonb_typeof(e.value) NOT IN ('string', 'null')) THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT l.id INTO v_id FROM institution.lti_launch l
   WHERE l.state_sha256 = p_state_sha256 AND l.taken_at IS NOT NULL AND l.verified_at IS NULL
     AND l.expires_at > statement_timestamp()
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  BEGIN
    UPDATE institution.lti_launch
       SET handle_sha256 = p_handle_sha256, verified_at = statement_timestamp(),
           message_type = p_claims->>'messageType', deployment_id = p_claims->>'deploymentId',
           platform_user_id = p_claims->>'platformUserId', platform_aai_id = p_claims->>'platformAaiId',
           lti_role = p_claims->>'ltiRole',
           context_id = p_claims->>'contextId', context_title = p_claims->>'contextTitle',
           resource_link_id = p_claims->>'resourceLinkId',
           deep_link_return_url = p_claims->>'deepLinkReturnUrl', deep_link_data = p_claims->>'deepLinkData',
           lineitem_url = p_claims->>'lineitemUrl', memberships_url = p_claims->>'membershipsUrl'
     WHERE id = v_id;
  EXCEPTION WHEN check_violation OR not_null_violation OR unique_violation THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END;
END
$$;

-- The caller's launch, claimed by the caller within the teacher window, of the
-- given type and claiming the teacher role; ZD404 otherwise.
CREATE FUNCTION institution.lti_teacher_launch(p_launch_id uuid, p_message_type text)
RETURNS institution.lti_launch
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_launch institution.lti_launch;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  SELECT * INTO v_launch FROM institution.lti_launch l
   WHERE l.id = p_launch_id AND l.institution_id = v_actor.institution_id
     AND l.claimed_by = v_actor.user_id AND l.message_type = p_message_type AND l.lti_role = 'teacher'
     AND l.claimed_at > statement_timestamp() - institution.lti_teacher_window();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  RETURN v_launch;
END
$$;

-- The signed-in account claims the verified launch behind a handle, within ten
-- minutes of its verification; the launch takes the account's institution. The
-- answer names the registration (issuer, clientId) and the institution's slug,
-- so the server keeps a registration to its own institution: it rolls the claim
-- back when they differ (U1: the institution is never a parameter). The launch
-- must name the account's own AAI@EduHr identity (hrEduPersonUniqueID, compared
-- without regard to letter case), else ZD409 and nothing is claimed or linked.
-- The platform's user id
-- is linked to the account here, once; a user id linked to another account, or
-- an account linked to another user id of the same issuer, is ZD409. Claiming the same launch again as the same account answers the same.
-- The answer: {launchId, issuer, clientId, institutionSlug, messageType,
-- ltiRole, contextTitle, assignmentId, suggestedAssignmentId}: assignmentId the assignment the
-- resource link is linked to, only when the caller has a relation to it;
-- suggestedAssignmentId the assignment named in the target (?assignment=),
-- only when the caller teaches it.
CREATE FUNCTION app.lti_launch_claim(p_handle_sha256 bytea)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_launch institution.lti_launch;
  v_owner uuid;
  v_assignment uuid;
  v_suggested uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_handle_sha256 IS NULL OR octet_length(p_handle_sha256) <> 32 THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  SELECT * INTO v_launch FROM institution.lti_launch l
   WHERE l.handle_sha256 = p_handle_sha256
     AND l.verified_at > statement_timestamp() - institution.lti_claim_window()
     AND (l.claimed_by IS NULL
          OR (l.claimed_by = v_actor.user_id AND l.institution_id = v_actor.institution_id))
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  -- The same person on both sides, before anything is claimed or linked.
  IF v_launch.platform_aai_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM identity.user_account u
        WHERE u.id = v_actor.user_id AND u.institution_id = v_actor.institution_id
          AND lower(u.hr_edu_person_unique_id) = lower(v_launch.platform_aai_id)) THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  INSERT INTO institution.lti_account_link (institution_id, issuer, platform_user_id, user_id)
  VALUES (v_actor.institution_id, v_launch.issuer, v_launch.platform_user_id, v_actor.user_id)
  ON CONFLICT DO NOTHING;
  SELECT k.user_id INTO v_owner FROM institution.lti_account_link k
   WHERE k.institution_id = v_actor.institution_id AND k.issuer = v_launch.issuer
     AND k.platform_user_id = v_launch.platform_user_id;
  IF v_owner IS DISTINCT FROM v_actor.user_id THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;

  IF v_launch.claimed_by IS NULL THEN
    UPDATE institution.lti_launch
       SET claimed_by = v_actor.user_id, claimed_at = statement_timestamp(), institution_id = v_actor.institution_id
     WHERE id = v_launch.id;
  END IF;

  IF v_launch.message_type = 'resource_link' THEN
    SELECT r.assignment_id INTO v_assignment FROM institution.lti_resource_link r
     WHERE r.institution_id = v_actor.institution_id AND r.issuer = v_launch.issuer
       AND r.deployment_id = v_launch.deployment_id AND r.resource_link_id = v_launch.resource_link_id;
    IF v_assignment IS NOT NULL AND institution.actor_assignment_role(v_assignment) IS NULL THEN
      v_assignment := NULL;
    END IF;
  END IF;
  v_suggested := (substring(v_launch.target_link_uri
    FROM '[?&]assignment=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(&|$)'))::uuid;
  IF v_suggested IS NOT NULL AND (v_launch.lti_role <> 'teacher'
     OR institution.actor_assignment_role(v_suggested) IS DISTINCT FROM 'teacher') THEN
    v_suggested := NULL;
  END IF;

  RETURN jsonb_build_object(
    'launchId', v_launch.id,
    'issuer', v_launch.issuer,
    'clientId', v_launch.client_id,
    'institutionSlug', (SELECT i.slug FROM identity.institution i WHERE i.id = v_actor.institution_id),
    'messageType', v_launch.message_type,
    'ltiRole', v_launch.lti_role,
    'contextTitle', v_launch.context_title,
    'assignmentId', v_assignment,
    'suggestedAssignmentId', v_suggested);
END
$$;

-- A teacher of the assignment links the resource link of their own resource
-- link launch to it (the launch claims the teacher role, at most an hour since
-- the claim). A link to another assignment is rewritten only by a teacher of
-- that assignment too (ZD409 otherwise). The answer: {assignmentId, scores,
-- members}: whether the platform named a line item and a membership list.
CREATE FUNCTION app.lti_link_resource(p_launch_id uuid, p_assignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_launch institution.lti_launch;
  v_institution uuid;
  v_existing uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_launch_id IS NULL OR p_assignment_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_launch := institution.lti_teacher_launch(p_launch_id, 'resource_link');
  v_institution := institution.require_course_assignment_teacher(p_assignment_id);
  IF v_institution IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT r.assignment_id INTO v_existing FROM institution.lti_resource_link r
   WHERE r.institution_id = v_actor.institution_id AND r.issuer = v_launch.issuer
     AND r.deployment_id = v_launch.deployment_id AND r.resource_link_id = v_launch.resource_link_id
   FOR UPDATE;
  IF FOUND AND v_existing <> p_assignment_id
     AND institution.actor_assignment_role(v_existing) IS DISTINCT FROM 'teacher' THEN
    RAISE EXCEPTION 'conflict' USING ERRCODE = 'ZD409';
  END IF;
  INSERT INTO institution.lti_resource_link (institution_id, issuer, client_id, deployment_id, resource_link_id,
                                             assignment_id, lineitem_url, memberships_url, linked_by)
  VALUES (v_actor.institution_id, v_launch.issuer, v_launch.client_id, v_launch.deployment_id,
          v_launch.resource_link_id, p_assignment_id, v_launch.lineitem_url, v_launch.memberships_url,
          v_actor.user_id)
  ON CONFLICT (institution_id, issuer, deployment_id, resource_link_id) DO UPDATE
    SET client_id = EXCLUDED.client_id, assignment_id = EXCLUDED.assignment_id,
        lineitem_url = EXCLUDED.lineitem_url, memberships_url = EXCLUDED.memberships_url,
        linked_by = EXCLUDED.linked_by, linked_at = statement_timestamp();
  RETURN jsonb_build_object(
    'assignmentId', p_assignment_id,
    'scores', v_launch.lineitem_url IS NOT NULL,
    'members', v_launch.memberships_url IS NOT NULL);
END
$$;

-- A teacher of the assignment answers the Deep Linking request of their own
-- launch, once. The answer: {issuer, clientId, deploymentId, returnUrl,
-- data, title}: what the signed response needs; title the assignment's.
CREATE FUNCTION app.lti_deep_link_target(p_launch_id uuid, p_assignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_launch institution.lti_launch;
  v_institution uuid;
  v_title text;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_launch_id IS NULL OR p_assignment_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_launch := institution.lti_teacher_launch(p_launch_id, 'deep_linking');
  IF v_launch.deep_link_used_at IS NOT NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  v_institution := institution.require_course_assignment_teacher(p_assignment_id);
  IF v_institution IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT v.title INTO v_title FROM institution.assignment a
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
   WHERE a.id = p_assignment_id;
  UPDATE institution.lti_launch SET deep_link_used_at = statement_timestamp() WHERE id = v_launch.id;
  RETURN jsonb_build_object(
    'issuer', v_launch.issuer,
    'clientId', v_launch.client_id,
    'deploymentId', v_launch.deployment_id,
    'returnUrl', v_launch.deep_link_return_url,
    'data', v_launch.deep_link_data,
    'title', coalesce(v_title, 'Ductura'));
END
$$;

-- A teacher of the assignment starts sending a score of an open student of its
-- course: one target per resource link of the assignment with a line item whose
-- platform knows the student (an account link of its issuer), at most 20. Each
-- target's event is written here, pending, and commits BEFORE the server sends
-- anything, so a score a platform took is never without its record, whatever
-- happens to the others. The answer: [{eventId, issuer, clientId, lineitemUrl,
-- platformUserId}], [] when no platform knows the student. No score reaches
-- the database.
CREATE FUNCTION app.lti_score_begin(p_assignment_id uuid, p_student_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_institution uuid;
  v_targets jsonb := '[]'::jsonb;
  v_target record;
  v_event uuid;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_assignment_id IS NULL OR p_student_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_institution := institution.require_course_assignment_teacher(p_assignment_id);
  IF v_institution IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  PERFORM 1 FROM institution.assignment a
    JOIN institution.course_member m ON m.course_id = a.course_id AND m.institution_id = a.institution_id
   WHERE a.id = p_assignment_id AND m.user_id = p_student_id AND m.role = 'student' AND m.member_to IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  FOR v_target IN
    SELECT r.issuer, r.client_id, r.lineitem_url, k.platform_user_id
      FROM institution.lti_resource_link r
      JOIN institution.lti_account_link k ON k.institution_id = r.institution_id AND k.issuer = r.issuer
     WHERE r.institution_id = v_actor.institution_id AND r.assignment_id = p_assignment_id
       AND r.lineitem_url IS NOT NULL AND k.user_id = p_student_id
     ORDER BY r.linked_at, r.id LIMIT 20
  LOOP
    INSERT INTO audit.lti_score_event (institution_id, assignment_id, student_id, actor_id, issuer, client_id)
    VALUES (v_actor.institution_id, p_assignment_id, p_student_id, v_actor.user_id, v_target.issuer,
            v_target.client_id)
    RETURNING id INTO v_event;
    v_targets := v_targets || jsonb_build_array(jsonb_build_object(
      'eventId', v_event, 'issuer', v_target.issuer, 'clientId', v_target.client_id,
      'lineitemUrl', v_target.lineitem_url, 'platformUserId', v_target.platform_user_id));
  END LOOP;
  RETURN v_targets;
END
$$;

-- The teacher who started it records one target's outcome, once: sent (the
-- platform took it), refused (the platform answered no) or unknown (no answer
-- or a time-out: the platform may hold it). Another's event, an unknown one or
-- one already decided is ZD404.
CREATE FUNCTION app.lti_score_outcome(p_event_id uuid, p_outcome text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_event_id IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('sent', 'refused', 'unknown') THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  UPDATE audit.lti_score_event e SET outcome = p_outcome, decided_at = statement_timestamp()
   WHERE e.id = p_event_id AND e.institution_id = v_actor.institution_id
     AND e.actor_id = v_actor.user_id AND e.outcome = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
END
$$;

-- A teacher of the assignment reads the membership list of its most recently
-- linked resource link that named one. The answer, null when there is none:
-- {issuer, clientId, membershipsUrl, linked: [{platformUserId, studentId}]}:
-- linked the platform user ids of open students of the course linked to their
-- account at that issuer.
CREATE FUNCTION app.lti_members_target(p_assignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor record;
  v_institution uuid;
  v_link record;
BEGIN
  SELECT * INTO v_actor FROM institution.require_actor();
  IF p_assignment_id IS NULL THEN
    RAISE EXCEPTION 'invalid input' USING ERRCODE = 'ZD422';
  END IF;
  v_institution := institution.require_course_assignment_teacher(p_assignment_id);
  IF v_institution IS DISTINCT FROM v_actor.institution_id THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'ZD404';
  END IF;
  SELECT r.issuer, r.client_id, r.memberships_url INTO v_link FROM institution.lti_resource_link r
   WHERE r.institution_id = v_actor.institution_id AND r.assignment_id = p_assignment_id
     AND r.memberships_url IS NOT NULL
   ORDER BY r.linked_at DESC, r.id LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'issuer', v_link.issuer,
    'clientId', v_link.client_id,
    'membershipsUrl', v_link.memberships_url,
    'linked', (SELECT coalesce(jsonb_agg(jsonb_build_object('platformUserId', k.platform_user_id,
                                                            'studentId', k.user_id)
                                         ORDER BY k.platform_user_id), '[]'::jsonb)
                 FROM institution.lti_account_link k
                 JOIN institution.assignment a ON a.id = p_assignment_id
                 JOIN institution.course_member m ON m.course_id = a.course_id
                  AND m.institution_id = a.institution_id AND m.user_id = k.user_id
                  AND m.role = 'student' AND m.member_to IS NULL
                WHERE k.institution_id = v_actor.institution_id AND k.issuer = v_link.issuer));
END
$$;

REVOKE ALL ON FUNCTION institution.refuse_lti_launch_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.refuse_lti_account_link_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.lti_attempt_lifetime() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.lti_claim_window() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.lti_teacher_window() FROM PUBLIC;
REVOKE ALL ON FUNCTION institution.lti_teacher_launch(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lti_attempt_put(bytea, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lti_attempt_take(bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lti_launch_record(bytea, bytea, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lti_launch_claim(bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lti_link_resource(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lti_deep_link_target(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION audit.refuse_lti_score_event_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lti_score_begin(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lti_score_outcome(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.lti_members_target(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lti_attempt_put(bytea, text, text, text, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.lti_attempt_take(bytea) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.lti_launch_record(bytea, bytea, jsonb) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.lti_launch_claim(bytea) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.lti_link_resource(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.lti_deep_link_target(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.lti_score_begin(uuid, uuid) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.lti_score_outcome(uuid, text) TO ductus_app;
GRANT EXECUTE ON FUNCTION app.lti_members_target(uuid) TO ductus_app;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA institution, app, audit FROM ductus_identity;

-- migrate:down
-- Local only; staging and production only go forward (Ductus docs/BACKEND.md §6).
SET LOCAL ROLE ductus_identity;
DROP FUNCTION app.lti_members_target(uuid);
DROP FUNCTION app.lti_score_outcome(uuid, text);
DROP FUNCTION app.lti_score_begin(uuid, uuid);
DROP FUNCTION app.lti_deep_link_target(uuid, uuid);
DROP FUNCTION app.lti_link_resource(uuid, uuid);
DROP FUNCTION app.lti_launch_claim(bytea);
DROP FUNCTION institution.lti_teacher_launch(uuid, text);
DROP FUNCTION app.lti_launch_record(bytea, bytea, jsonb);
DROP FUNCTION app.lti_attempt_take(bytea);
DROP FUNCTION app.lti_attempt_put(bytea, text, text, text, text);
DROP FUNCTION institution.lti_teacher_window();
DROP FUNCTION institution.lti_claim_window();
DROP FUNCTION institution.lti_attempt_lifetime();
DROP TABLE audit.lti_score_event;
DROP FUNCTION audit.refuse_lti_score_event_change();
DROP TABLE institution.lti_resource_link;
DROP TABLE institution.lti_account_link;
DROP TABLE institution.lti_launch;
DROP FUNCTION institution.refuse_lti_account_link_change();
DROP FUNCTION institution.refuse_lti_launch_change();
