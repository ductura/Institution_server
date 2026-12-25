# Zapečaćene procjene u Studiju

Svaka operacija koristi `withActor`. Funkcija `collaboration.list_studio_assessments` vraća krugove procjene rada vidljive prijavljenoj osobi: autoru sve krugove njegova rada, nastavniku samo krugove koje je sam otvorio. Odgovor druge strane baza vraća tek kad je pozivatelj predao svoj; do tada samo podatak postoji li. Priključak čita JSON iz jednog retka.

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.

`collaboration.write_studio_assessment` provjerava odnos prema radu, stranu pozivatelja i oblik naredbe. Odgovor se predaje jednom i više se ne mijenja. Pogreške baze prevode se u zatvoren skup ishoda bez sadržaja zahtjeva.
