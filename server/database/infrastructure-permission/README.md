# infrastructure-permission

Dopuštenje „infrastruktura” (SRV-DOPUSTENJE-INFRA, migracija `20261221910000_infrastructure_permission.sql`): operaterova dodjela i opoziv, popis dodjela na snazi i dnevnik radnji te provjera vlastitog dopuštenja. Tko smije, odlučuje baza (operater s retkom u `identity.platform_operator`; nositelj je mrežni inženjer na snazi ili potvrđeni administrator ustanove). Greške baze postaju odbijanja, a red izvan svoje klase je „unavailable”. Redak nosi samo interne ID-jeve i vremena, nikad ime.
