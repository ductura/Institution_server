-- Synthetic receipt keys for suggestion publication tests. The database
-- attachment RPC validates the envelope and scope; real cryptographic
-- signing is exercised by the HTTP/PostgreSQL integration test.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES
  ('suggestion-key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
   'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
   date_trunc('minute', now()) - interval '1 day'),
  ('suggestion-key-b', '1', '00000000-0000-4000-8000-0000000000d2', pg_temp.id('fak_b'), 'receipt', 'Ed25519',
   'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('22', 32), 'hex'), 'base64'), '='), '+/', '-_'),
   date_trunc('minute', now()) - interval '1 day');
RESET ROLE;

CREATE FUNCTION pg_temp.sign_suggestion_receipt(p_actor text, p_request text,
  p_package text DEFAULT 'pkg-a', p_key text DEFAULT 'suggestion-key-a')
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT outcome FROM app.attach_receipt_signature(%L::uuid, %L, %L::jsonb)',
    r.id, pg_temp.sha(r.receipt_payload),
    jsonb_build_object('algorithm', 'Ed25519', 'keyId', p_key, 'keyVersion', '1',
                      'signatureEncoding', 'raw', 'signatureBase64Url', repeat('A', 86))::text))
    FROM evidence.receipt r
   WHERE r.evidence_package_id = p_package AND r.client_request_id = p_request
$$;
