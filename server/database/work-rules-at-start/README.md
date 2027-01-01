# Pravila s početka zadatka

Priključak za rutu `work.rules-at-start.get` iz ugovora [work-rules-at-start-v1](../../../docs/contracts/work-rules-at-start-v1.md) (R-155, migracija 20261231230000). Jedan poziv je jedna transakcija: najprije se razriješi oznaka rada (anonimno ocjenjivanje), a zatim `app.work_rules_at_start` provjeri pravo i vrati verziju pravila fakulteta i profil evidencije iz prve verzije zadatka. Redak izvan očekivanog oblika je `unavailable`.
