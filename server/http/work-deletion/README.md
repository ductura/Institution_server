# work-deletion

HTTP sloj nad košem nacrta i odlučenim brisanjem predanog rada (ARH-D2, D-299; migracija `20261226380000`). Student stavlja vlastiti nacrt u koš, vraća ga i čita koš, traži brisanje predanog rada i čita svoje zahtjeve; administrator ustanove čita zahtjeve koji čekaju te ih odobrava ili odbija. Vlasništvo, ustanovu i ulogu odlučuje baza; ovdje su samo okvir zahtjeva i prijevod odgovora u problem+json. Tuđi i nepostojeći rad daju isti 404. Nijedna ruta ne briše podatke: odobrenje je samo odluka i trag.
