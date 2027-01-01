# Verzije crteža u snimci (R-11)

`readReplayDrawingVersions` čita `app.read_replay_drawing_versions` (20270101130000) za `work.replay-drawing-versions.get`: verzije crteža rada redom kojim ih je poslužitelj zabilježio, svaka sa zadnjim segmentom zapisa primljenim prije nje (`null` prije prvog). Baza odlučuje tko čita (odnos snimke i odnos crteža, C-23) i gdje verzija stoji; vrijeme iz nje ne izlazi. Neispravan redak čini cijeli odgovor nedostupnim, nikad kraćim. Ugovor: [docs/contracts/work-drawings-v1.md](../../../docs/contracts/work-drawings-v1.md), „Mjesto u snimci”.
