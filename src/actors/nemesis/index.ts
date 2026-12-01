/**
 * Nemesis actor + read-only Git smart-HTTP exports.
 *
 * Mounting the Git endpoint in the production HTTP server (`src/server/http.ts` / `src/server/main.ts`):
 *
 * ```ts
 * import { createMountableNemesisGitHandler } from "../actors/nemesis/index.ts";
 *
 * const handleNemesisGit = createMountableNemesisGitHandler(
 *   (playerId) => client.nemesis.get([playerId]),
 *   {
 *     canonicalizePlayerId: (id) => id.trim().toLowerCase(),
 *     maxRequestBytes: 1 * 1024 * 1024,
 *     maxResponseBytes: 64 * 1024 * 1024,
 *     maxConcurrentPacks: 4,
 *   },
 * );
 *
 * // Inside the Node HTTP request listener (before API route auth, because Git
 * // smart-HTTP carries its own Basic/Bearer owner token checked inside nemesis.onRequest):
 * if (await handleNemesisGit(req, res)) return;
 * ```
 *
 * Routes handled:
 * - `GET  /nemesis/<playerId>.git/info/refs?service=git-upload-pack` (and `/<playerId>.git/...`)
 * - `POST /nemesis/<playerId>.git/git-upload-pack`
 * - `POST /nemesis/<playerId>.git/git-receive-pack` (rejected read-only with 403 after owner auth)
 *
 * Privileged RPC actions (`applyGame`, `setOwnerToken`) require a valid owner token
 * or internal token via either `gameMeta.authToken` / `setOwnerToken(..., auth)` or
 * RivetKit connection params (`{ ownerToken | internalToken | authToken }`).
 */
export {
  DEFAULT_NEMESIS_LIMITS,
  DEFAULT_PGN_HASH,
  createNemesisActor,
  createNemesisAdmission,
  gameMarkerPathFor,
  migrateNemesisTables,
  nemesis,
  normalizePgnHash,
  receiptKeyFor,
  revisionReceiptPathFor,
  type NemesisActorOptions,
  type NemesisAfterGroveCommitInfo,
  type NemesisApplicationOutcome,
  type NemesisCreateInput,
  type NemesisGameMarker,
  type NemesisRevisionReceipt,
  type NemesisSetOwnerTokenAuth,
} from "./actor.ts";
export {
  DEFAULT_GIT_MAX_CONCURRENT_PACKS,
  DEFAULT_GIT_MAX_REQUEST_BYTES,
  DEFAULT_GIT_MAX_RESPONSE_BYTES,
  createMountableNemesisGitHandler,
  createNemesisGitHandler,
  isNemesisGitRequest,
  parseNemesisGitRoute,
  startNemesisGitServer,
  type MountableNemesisGitHandler,
  type NemesisFetchHandle,
  type NemesisGitHandlerOptions,
  type NemesisGitServer,
  type ParsedNemesisGitRoute,
  type ResolveNemesisActor,
} from "./http.ts";
export {
  MIN_GAMES_FOR_STYLE_CHANGE,
  NEMESIS_FILE_PATHS,
  computeNemesisUpdate,
  type CurrentNemesisFiles,
  type NemesisFilePath,
  type NemesisOpenings,
  type NemesisStyle,
  type NemesisUpdateInput,
  type NemesisUpdateResult,
  type NemesisWeaknesses,
  type NextNemesisFiles,
  type OpeningStats,
  type PatternStats,
  type RecentMomentExample,
  type StyleTargetPattern,
} from "./update.ts";
