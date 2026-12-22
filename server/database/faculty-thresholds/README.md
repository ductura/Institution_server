# faculty-thresholds (baza)

Port baze za pragove fakulteta po vrsti podrijetla (SRV-1111, 20261213100400): jedan RPC po
operaciji kroz `withActor`; odbijanja su ishodi, ne iznimke. Vraća samo pragove i tri riječi
usporedbe, nikad udio.

Rad se u istoj transakciji nalazi po oznaci iz zahtjeva (`withWork`, [work-ref](../work-ref/README.md)); dok su imena skrivena, stvarni id daje isti odgovor kao nepoznat.
