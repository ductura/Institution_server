# Izjava studenta za nastavnika

`GET /api/v1/teacher/assignments/{assignmentId}/students/{studentId}/declaration` vraća izjavu vezanu uz živu predaju studenta (`bound`) ili `none`. Odgovor se ne sprema u predmemoriju. Sadržaj koji ne odgovara ugovoru daje 503.

Dok su imena zadatka skrivena, `{studentId}` je oznaka studenta, a vezana izjava izlazi samo kroz `teacher.declaration-fourth.get` u stanju `withheld`. Ranije verzije tada odgovaraju 503, i za `none`. Pravilo je u [anonymous-grading-v1.md](../../../docs/contracts/anonymous-grading-v1.md).
