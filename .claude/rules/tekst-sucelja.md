---
paths:
  - "locales/**"
---

# Područje: tekst sučelja i poruke

Podsjetnik, ne pravilo. Pravila su u Ductus [docs/PRODUCT.md](https://github.com/danielrisavi77-create/Ductus/blob/main/docs/PRODUCT.md) §5 („Rječnik sučelja”) i [CLAUDE.md](https://github.com/danielrisavi77-create/Ductus/blob/main/CLAUDE.md) („Jezik”); izvorni podsjetnik je Ductus [.claude/rules/sucelje.md](https://github.com/danielrisavi77-create/Ductus/blob/main/.claude/rules/sucelje.md).

- Tekst sučelja na hrvatskom; nijedan izraz iz lijevog stupca rječnika, ni engleski ekvivalent. Rječnik vrijedi i za tekstove u `locales/` koje sučelje prikazuje.
- Skener zabranjenih izraza čita samo `locales/**` i radi u `pnpm test` ([scripts/forbidden-terms/README.md](../../scripts/forbidden-terms/README.md)); tekst izvan `locales/` i dalje provjerava review.
- Promjena koja dira pravilo iz Ductus `docs/PRODUCT.md` §5 je `Risk: critical` (Ductus [docs/ENGINEERING_SYSTEM.md](https://github.com/danielrisavi77-create/Ductus/blob/main/docs/ENGINEERING_SYSTEM.md) §5).
