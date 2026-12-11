# HTTP za opterećenje mentora

`GET /api/v1/institution/mentor-workload` (SRV-MENTOR-OPTEREC, vlasnik 11. 12. 2026.) daje potvrđenom administratoru vlastite ustanove po jedan redak za svakog nastavnika s potvrđenom, neopozvanom ulogom i za svakoga s otvorenim mentorstvom: ime (dva atributa AAI@EduHr, `null` ako ih pružatelj nije dao), broj mentoranda (različiti studenti otvorenih mentorstava) i broj radova koji čekaju pregled (živa predaja zadatka mentorstva čiju predanu verziju mentor nije označio pregledanom). Redoslijed je po imenu, nikad po brojevima. Bez studenta, zadatka, rada, teksta i filtra; ustanova dolazi iz sesije.

Bez kolačića sesije 401 `unauthorized`, s tuđim podrijetlom 403, s bilo kojim upitom 422, račun koji nije administrator 403 (odlučuje baza), odgovor izvan ugovora 503. Odgovor nosi `Cache-Control: no-store`. Opis podataka: `docs/contracts/institution-mentor-workload-v1.md`.
