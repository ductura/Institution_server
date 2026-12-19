# server/import/svg

SLIKA-SVG-SRV: `sanitizeSvg` čita učitanu SVG sliku strogim XML čitačem iz `../docx` i ponovno je piše s popisa dopuštenih elemenata crteža i prezentacijskih atributa, tako da u spremljenoj datoteci nema ničega što se pokreće ili dohvaća. Pravila i granice su u [README područja](../README.md) i u komentaru `sanitize.ts`; zove ga `server/http/attachments` (rute `work.attachments-svg.*`).
