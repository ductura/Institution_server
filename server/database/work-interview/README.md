# Priprema za razgovor

Deset RPC-a glavne baze čitaju pripremu rada, dodaju i brišu pitanja, zatvaraju pitanje s razlogom i odgovorom je li uzrok greška sustava, vežu pitanje uz kriterij rubrike, šalju poziv, bilježe termin i održan razgovor te spremaju studentova objašnjenja i priloge bilješke (tekst ili PDF do 1 MiB, nakon poziva, dok razgovor nije održan). Identitet dolazi iz sesije vezane uz transakciju. Adapter vrijeme pretvara u UTC za HTTP odgovor. Nema polja za ishod, ocjenu, sankciju ni sumnju.

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.
