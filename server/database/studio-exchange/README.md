# Razmjena u Studiju

Svaka operacija koristi `withActor`. Funkcija `collaboration.get_studio_exchange` vraća samo zapise dostupne prijavljenoj osobi za odabrani rad i vrstu razmjene. Priključak čita JSON iz jednog retka. HTTP sloj provjerava oblik odgovora i vrstu svakog zapisa.

`collaboration.write_studio_exchange` provjerava odnos prema radu, dopuštenje za radnju i očekivanu reviziju. Neuspješan upis ne potvrđuje se klijentu. Pogreške baze prevode se u zatvoren skup ishoda bez sadržaja zahtjeva.
