# Mjesta komentara i izjava u reprodukciji

Priključak za rutu `work.replay-moments.get` iz ugovora [replay-moments-v1](../../../docs/contracts/replay-moments-v1.md) (R-13-SRV, migracija 20261229170000). Jedan poziv je jedna transakcija: najprije se razriješi oznaka rada (anonimno ocjenjivanje), a zatim `app.read_replay_moments` provjeri pravo, zabilježi nastavnikovo čitanje i vrati mjesta. Redak izvan očekivanog oblika je `unavailable`.
