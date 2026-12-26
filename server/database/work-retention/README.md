# server/database/work-retention

[withWork](../work-ref/README.md) prvo razrješava oznaku rada, a u istoj transakciji funkcija `app.read_work_retention` provjerava odnos korisnika prema radu. Prazan rezultat za tuđi i nepostojeći rad daje isti odgovor. Čita se samo pravilo vezano pri kliku na predaju. Povlačenje ostavlja rad bez predaje, a povrat na doradu zadržava pravilo do novog klika.
