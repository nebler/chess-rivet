# Hand-written core

Files the author will rewrite by hand (see docs/BUILD-1.md).

- `src/domain/game-identity.ts` — canonical external ID, stable game ID, PGN normalization/hash, duplicate vs revised-PGN classification.
- `src/actors/nemesis/update.ts` — pure nemesis profile update rule (moments → `weaknesses.json`, `openings.json`, `style.json`, `README.md`; style only changes once a pattern is seen in ≥2 distinct games).
- `src/domain/classify.ts` — placeholder win-chance-drop classifier (`winChance`, `cpFromPlayerPov`, `classifyWinChanceDrop`, `selectMomentsByWinDrop`).


