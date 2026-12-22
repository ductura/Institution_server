CREATE SCHEMA demo_store;
REVOKE ALL ON SCHEMA demo_store FROM PUBLIC;
CREATE TABLE demo_store.segment (
  object_key text PRIMARY KEY CHECK (length(object_key) <= 256),
  body bytea NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 2097152),
  CHECK (right(object_key,69) = encode(sha256(body),'hex') || '.json')
);
REVOKE ALL ON demo_store.segment FROM PUBLIC;
GRANT USAGE ON SCHEMA demo_store TO ductura_stg_store;
GRANT SELECT, INSERT ON demo_store.segment TO ductura_stg_store;
