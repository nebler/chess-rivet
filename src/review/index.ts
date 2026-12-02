/**
 * The review runner accepts two independent search profiles.
 * `scanProfile.nodes` sets the budget for every nonterminal position. The runner
 * checks repetitions on the full board and sends individual FENs to the engine's
 * background cache. Changing the budget restarts unfinished scan checkpoints.
 *
 * `confirmationProfile.nodes` and `recheckNodes` set the candidate search budgets.
 * Confirmation passes the initial FEN, UCI history, and an optional forced move.
 * The runner confirms up to six ordinary candidates and six conversion candidates.
 * It stops once it has enough verified lessons and rechecks at most two borderline
 * positions by default. The profile can override these limits.
 * For older games it uses `backfillConfirmationProfile`. An explicit
 * `confirmationProfile` applies to every game. Probes run within the worker limit
 * and checkpoint by position, history, move, and budget.
 * Both profiles use the game's pinned engine fingerprint and override search nodes.
 *
 * `buildReviewedGame` accepts the ordered scan and a confirmation search callback.
 * It returns moments, game insights, and the conversion entry for the review commit.
 */
export {
  BACKFILL_CONFIRMATION_PROFILE,
  buildMomentsFromEvaluations,
  buildReviewedGame,
  createResumableReviewRunner,
  DEFAULT_SCAN_PROFILE,
  extractGamePositions,
  moveToUci,
  playUciLine,
  readOrBackfillReviewInsights,
  REVIEW_CONFIRMATION_PROFILE,
  stepKeyForPly,
  terminalEvaluation,
  toApplyGameMeta,
  toMomentSummaries,
  type ExtractedGamePositions,
  type ResumableReviewRunnerOptions,
  type ScanProfile,
} from "./resumable.ts";
export type { ConfirmationProfile } from "../domain/classify.ts";
