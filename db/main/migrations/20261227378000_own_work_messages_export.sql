-- migrate:up
-- ARH-SRV-1: the export of one's own data holds the messages the person wrote
-- about a work, as it holds the messages they wrote in conversations. Only their
-- own: what others wrote is the others' data.
SET LOCAL ROLE ductus_migrator;
GRANT CREATE ON SCHEMA app TO ductus_identity;
SET LOCAL ROLE ductus_identity;

CREATE OR REPLACE FUNCTION app.my_data_export_contents(p_export uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'profile', (
      SELECT pg_catalog.jsonb_build_object(
        'givenName', n.given_name,
        'familyName', n.family_name,
        'institution', pg_catalog.jsonb_build_object('slug', i.slug, 'displayName', s.display_name),
        'roles', (
          SELECT coalesce(pg_catalog.jsonb_agg(r.role ORDER BY r.role), '[]'::jsonb) FROM (
            SELECT CASE ir.role WHEN 'admin' THEN 'institution_admin' ELSE ir.role END AS role
              FROM institution.institution_role ir
             WHERE ir.user_id = e.user_id AND ir.institution_id = e.institution_id AND institution.role_in_force(ir)
            UNION
            SELECT 'network_engineer' FROM identity.network_engineer_appointment ne
             WHERE ne.user_id = e.user_id AND ne.institution_id = e.institution_id
               AND ne.revoked_at IS NULL AND ne.appointed_at <= pg_catalog.now()
            UNION
            SELECT 'student' FROM institution.course_member m
             WHERE m.user_id = e.user_id AND m.institution_id = e.institution_id
               AND m.role = 'student' AND m.member_to IS NULL) r),
        'interfaceLocale', p.interface_locale,
        'accountCreatedAt', u.created_at)
        FROM identity.user_account u
        JOIN identity.institution i ON i.id = u.institution_id
        LEFT JOIN institution.institution_settings s ON s.institution_id = u.institution_id
        LEFT JOIN identity.person_name n ON n.user_id = u.id AND n.institution_id = u.institution_id
        LEFT JOIN identity.user_preference p ON p.user_id = u.id AND p.institution_id = u.institution_id
       WHERE u.id = e.user_id AND u.institution_id = e.institution_id),
    'settings', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'key', v.key, 'value', v.value, 'updatedAt', v.updated_at) ORDER BY v.key), '[]'::jsonb)
        FROM settings.value v
       WHERE v.level = 'personal' AND v.user_id = e.user_id AND v.institution_id = e.institution_id),
    'settingsHistory', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'key', c.key, 'oldValue', c.old_value, 'newValue', c.new_value, 'byBound', c.cause = 'bound',
               'changedByMe', c.changed_by = e.user_id, 'changedAt', c.changed_at)
             ORDER BY c.changed_at, c.id), '[]'::jsonb)
        FROM settings.change c
       WHERE c.level = 'personal' AND c.user_id = e.user_id AND c.institution_id = e.institution_id),
    'notifications', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'kind', o.kind, 'createdAt', o.created_at, 'readAt', o.read_at, 'archivedAt', o.archived_at)
             ORDER BY o.created_at, o.id), '[]'::jsonb)
        FROM institution.notification o
       WHERE o.recipient_id = e.user_id AND o.institution_id = e.institution_id),
    'messages', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'conversationId', m.conversation_id, 'conversationKind', c.kind, 'sentAt', m.created_at,
               'body', m.body)
             ORDER BY m.created_at, m.id), '[]'::jsonb)
        FROM institution.conversation_message m
        JOIN institution.conversation c ON c.id = m.conversation_id AND c.institution_id = m.institution_id
       WHERE m.sender_id = e.user_id AND m.institution_id = e.institution_id),
    'studioNotebooks', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'documentId', s.document_id, 'assignmentId', s.assignment_id, 'revision', s.revision,
               'state', s.state)
             ORDER BY s.document_id), '[]'::jsonb)
        FROM collaboration.student_studio s
       WHERE s.owner_id = e.user_id AND s.institution_id = e.institution_id),
    'workMessages', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'documentId', w.document_id, 'assignmentId', w.assignment_id, 'sentAt', w.created_at,
               'body', w.body)
             ORDER BY w.created_at, w.id), '[]'::jsonb)
        FROM collaboration.work_message w
       WHERE w.author_id = e.user_id AND w.institution_id = e.institution_id))
    FROM app.my_data_export e
   WHERE e.id = p_export
$function$;

SET LOCAL ROLE ductus_migrator;
REVOKE CREATE ON SCHEMA app FROM ductus_identity;

-- migrate:down
DO $$ BEGIN
  RAISE EXCEPTION 'ARH-SRV-1 own_work_messages_export does not go down; recreate the local database';
END $$;
