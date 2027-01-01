# Provjere izvora

Priključak za rute iz ugovora [source-checks-v1](../../../docs/contracts/source-checks-v1.md) (R-8, migracija 20270101010000). `subject` čita spremljeni izvor i prije vanjskog upita odbija pun zapis, `record` dodaje ishod, a `list` vraća sve provjere rada od najstarije. Svaki je poziv zasebna transakcija koja najprije razriješi oznaku rada; pravo provjerava baza. Upit prema katalogu ide između dviju transakcija, nikad unutar njih. Redak izvan očekivanog oblika je `unavailable`.
