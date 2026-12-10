# server/contracts/import

Ugovor uvoza (SRV-1801, plan M8.0-S1, D-290 do D-292). Odluka i plan napada: [docs/adr/import-contract.md](../../../docs/adr/import-contract.md). **PRIJEDLOG do reviewa;** uvoz se ovdje ne gradi.

- `manifest.ts`: manifest `ductus-import-manifest-v1`, tri hasha, kanonski tekst i provjera B3;
- `manifest-v2.ts`: manifest `ductus-import-manifest-v2` (ADR [manifest uvoza v2](../../../docs/adr/import-manifest-v2.md)): i `odt`, tragovi uz svaki format, `contentSchemaVersion` i uz DOCX popis izostavljenog (`omitted`, vrsta i broj); v1 ostaje kakav jest;
- `import-event.ts`: zapis `import_event` i mentorova projekcija;
- `file-facts.ts`: zatvoren zapis tehničkih činjenica koje datoteka sama navodi (PROC-META-SRV, [ugovor](../../../docs/contracts/import-file-facts-v1.md)); izvan manifesta i svakog hasha, M1 i M16 ga u manifestu odbijaju;
- `file-name.ts`: normalizacija naziva datoteke (izvan svakog hasha);
- `limits.ts`: granice čitanja (samo se pooštravaju);
- `package-rules.ts`: makroi, ugrađeni objekti, vanjske poveznice i kodovi odbijanja čitanja;
- `confirmation.ts`: idempotentna potvrda pregleda i oblik na žici.

Uvozi samo `@sinclair/typebox`. Golden vektori u `golden-vectors/` ne generiraju se iz koda pod testom; v1 je bajt po bajt isti kao u Ductusu, a Ductusova strana v2 (`import-manifest-v2.json`) zaseban je zadatak.
