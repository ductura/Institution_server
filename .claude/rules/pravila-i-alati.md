---
paths:
  - "CLAUDE.md"
  - "AGENTS.md"
  - ".claude/**"
  - ".github/**"
---

# Područje: pravila rada, gate i alati

Podsjetnik, ne pravilo. Pravila su u [docs/pravila/CLAUDE.md](https://github.com/ductura/.github/blob/main/docs/pravila/CLAUDE.md) §4 („Spajanje”) i §6 („Zabrane”).

- Ove putanje vodi kao `Risk: critical`: traže zelen `ci-ok` na točnom headu i neovisno ODOBRENO (§4). Hookovi, `settings.json` i governance mijenjaju se samo uz izričito Danielovo odobrenje (§6).
- [CLAUDE.md](../../CLAUDE.md), [AGENTS.md](../../AGENTS.md) i ova pravila ostaju tanki adapteri bez novih pravila; izvor svakog pravila su pravila Ducture ili dokument u Ductusu.
- Svaka datoteka ovdje i `AGENTS.md` upućuju na barem jedan izvor; relativna poveznica vodi na postojeću datoteku u repou, a vanjska na dokument s ručno provjerenog popisa. To provjerava `server/agent-rules.test.ts`. Da je svaka stavka preslika izvora, provjerava review. Nova vanjska poveznica traži redak u popisu izvora u `server/agent-rules.ts`.
- Ne mijenjaj postavke repoa na GitHubu ni zaštitu grane (§6).
