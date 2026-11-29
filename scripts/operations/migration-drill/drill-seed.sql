-- Invented rows for the local migration drill (POG-MIGRACIJE). Only tables
-- that exist since 20261101010000_institution_issuer, so a drill to any
-- version X from there on can fill them (earlier: seed_failed). No real person, institution
-- or text; the domains are reserved test names.
INSERT INTO identity.institution (slug, aai_home_org) VALUES
  ('proba-migracije-a', 'proba-a.ductura.test'),
  ('proba-migracije-b', 'proba-b.ductura.test'),
  ('proba-migracije-bez-prijave', NULL);

INSERT INTO identity.institution_issuer (institution_id, oidc_issuer)
SELECT id, 'http://localhost:8090'
  FROM identity.institution WHERE slug IN ('proba-migracije-a', 'proba-migracije-b');
