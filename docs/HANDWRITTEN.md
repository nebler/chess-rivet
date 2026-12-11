# Hand-written core

The author owns these parts of the code.

- `src/domain/game-identity.ts` defines canonical external IDs, stable game IDs, PGN normalization and hashing, and the distinction between a duplicate and a revision.
- The drill attempt receipt logic in `src/actors/bank/drills.ts` (`submit`) decides when an attempt counts and that it counts exactly once. Keep the public interface and tests stable.
