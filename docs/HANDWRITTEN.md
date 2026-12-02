# Hand-written core

The author owns these parts of the code.

- `src/domain/game-identity.ts` defines canonical external IDs, stable game IDs, PGN normalization and hashing, and the distinction between a duplicate and a revision.
- `src/drill/schedule.ts` and the drill attempt receipt logic define spacing and when to apply an attempt. Keep the public interface and tests stable.
