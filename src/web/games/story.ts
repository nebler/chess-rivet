import { canTradeAttacker, threatenedSquares } from "../recapture.ts";
import { Chess, type Move } from "chess.js";
import type { Color, MomentRecord } from "../../domain/types.ts";
import { isTrainableMoment } from "../../puzzles/eligibility.ts";
import { PIECE, moveCaption } from "../moveCaption.ts";

/**
 * Why a turning point mattered, read only from the saved review: the played move and the
 * engine's first reply, each replayed with chess.js before anything is drawn or said.
 */

export type GameRecordState = "followed" | "differs" | "ended" | "unknown";

export type Consequence = "mate" | "fork" | "capture" | "attack" | "check" | "quiet";

export interface Target { readonly square: string; readonly piece: string }

export interface Story {
  readonly owner: Color;
  readonly fen: string;
  readonly played: Move;
  /** The engine's best reply after the played move, if the evidence holds up. */
  readonly reply?: Move;
  readonly consequence?: Consequence;
  /** The player's pieces the reply hits (fork, capture or single attack). */
  readonly targets: readonly Target[];
  /** The player can take the attacker without losing material to an immediate recapture. */
  readonly capturable?: boolean;
  /** Whether the reply was also the move played in the game; undefined when the game can't be matched. */
  readonly happened?: boolean;
  /**
   * What the game record says about the reply: "followed" (the game played it), "differs" (another
   * move was played, see `actual`), "ended" (no move after yours) or "unknown" (no readable record).
   * Only "followed" lets the copy say the reply happened.
   */
  readonly record: GameRecordState;
  /** The move actually played in the game, when it differs from the engine reply. */
  readonly actual?: Move;
  /** The reply would give away a practice answer: keep its route behind a click. */
  readonly guarded: boolean;
}

/** A game's moves, parsed once per report and shared by every turning point in it. */
export type GameMoves = readonly Move[];

const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const sameSpot = (a: string, b: string) => a.split(" ").slice(0, 4).join(" ") === b.split(" ").slice(0, 4).join(" ");

/** The game's verbose move list, or undefined when the PGN can't be read. */
export function gameMoves(pgn: string | undefined): GameMoves | undefined {
  if (!pgn) return undefined;
  try {
    const chess = new Chess();
    chess.loadPgn(pgn);
    return chess.history({ verbose: true });
  } catch { return undefined; }
}

/** The move after the played one in the game record, when the moves line up with the moment. */
function gameReply(moves: GameMoves | undefined, moment: MomentRecord): Move | null | undefined {
  if (!moves) return undefined;
  const candidates = moves.flatMap((move, index) =>
    move.lan === moment.playedUci && sameSpot(move.before, moment.fen) ? [index] : []);
  if (!candidates.length) return undefined;
  const index = candidates.reduce((a, b) => Math.abs(b - moment.ply) < Math.abs(a - moment.ply) ? b : a);
  return moves[index + 1] ?? null;
}

function hits(after: Chess, move: Move): Target[] {
  const targets = threatenedSquares(after, move);
  const victims = after.board().flat().flatMap(piece => piece && targets.has(piece.square) ? [piece] : []);
  return victims.sort((a, b) => VALUE[b.type]! - VALUE[a.type]!).map(piece => ({ square: piece.square, piece: piece.type }));
}

const takenSquare = (move: Move) => move.isEnPassant() ? move.to[0]! + move.from[1] : move.to;

/**
 * Read one turning point. `game` is the game's parsed moves (see gameMoves); a PGN string
 * is parsed here, so callers with several moments should parse once and pass the moves.
 */
export function readStory(moment: MomentRecord, owner: Color, game?: GameMoves | string): Story | null {
  let played: Move;
  try {
    played = new Chess(moment.fen).move(moment.playedUci);
  } catch { return null; }
  if (played.color !== owner[0]) return null;
  const trainable = isTrainableMoment(moment);
  const base = { owner, fen: moment.fen, played, targets: [] as Target[] };
  const actualMove = gameReply(typeof game === "string" ? gameMoves(game) : game, moment);
  // A missed-threat question must reveal the same move its explanation teaches.
  const threat = moment.evidence?.threat?.uci;
  const step = moment.evidence?.punishLine?.[0];
  let reply: Move | undefined;
  try {
    const uci = moment.kind === "missed-threat" && threat ? threat : step?.uci;
    if (uci) reply = new Chess(played.after).move(uci);
  } catch { reply = undefined; }
  if (!reply) {
    const record: GameRecordState = actualMove ? "differs" : actualMove === null ? "ended" : "unknown";
    return { ...base, guarded: false, record, ...(actualMove ? { actual: actualMove } : {}) };
  }

  const after = new Chess(reply.after);
  const attacked = hits(after, reply);
  // A piece that can simply be taken threatens nothing decisive: no fork, no attack.
  const capturable = canTradeAttacker(after, reply.to);
  // A fork names at least two pieces worth defending; pawns don't count.
  const pieces = attacked.filter(target => target.piece !== "p");
  const forkTargets = !capturable && pieces.length >= 2 &&
    (after.inCheck() || moment.motif?.includes("fork") || VALUE[pieces[1]!.piece]! > VALUE[reply.piece]!)
    && (!reply.captured || VALUE[pieces[0]!.piece]! >= VALUE[reply.captured]!) ? pieces.slice(0, 2) : null;
  let consequence: Consequence;
  let targets: Target[] = [];
  if (after.isCheckmate()) consequence = "mate";
  else if (forkTargets) { consequence = "fork"; targets = forkTargets; }
  else if (reply.captured) {
    consequence = "capture";
    targets = [{ square: takenSquare(reply), piece: reply.captured }];
  } else if (!capturable && pieces[0] && VALUE[pieces[0].piece]! > VALUE[reply.piece]! && pieces[0].piece !== "k") {
    consequence = "attack"; targets = [pieces[0]];
  } else if (after.inCheck()) consequence = "check";
  else consequence = "quiet";

  // Missed-threat drills ask for the threatened square, so the reply's route stays hidden until asked.
  const guarded = trainable && (moment.kind === "missed-threat" || threat === reply.lan);
  const happened = actualMove === undefined ? undefined : actualMove?.lan === reply.lan;
  const record: GameRecordState = actualMove === undefined ? "unknown" : actualMove === null ? "ended" : happened ? "followed" : "differs";
  return {
    ...base, reply, consequence, targets, guarded, capturable, record,
    ...(happened === undefined ? {} : { happened }),
    ...(actualMove && !happened ? { actual: actualMove } : {}),
  };
}

const pieceWord = (piece: string) => PIECE[piece as keyof typeof PIECE];
const named = (target: Target) => `${pieceWord(target.piece)} on ${target.square}`;
const both = (targets: readonly Target[], name: (target: Target) => string) => targets.map(name).join(" and ");
const plainSan = (san: string) => san.replace(/[+#]$/, "");

/**
 * The reply isn't positively matched to the game record: everything about it is "would", never
 * "did". That covers a different move, a game that ended there, and a record that can't be read.
 */
export const hypothetical = (story: Story) => story.record !== "followed";

function unevenExchange(story: Story) {
  const m = story.reply;
  return story.consequence === "capture" && m?.captured && !m.promotion && !story.played.captured &&
    VALUE[m.piece]! < VALUE[m.captured]! &&
    new Chess(m.after).moves({ verbose: true }).some(move => move.captured && move.to === m.to);
}

function canTradeBack(story: Story) {
  const move = story.reply;
  return story.consequence === "capture" && story.capturable && move?.captured &&
    VALUE[move.promotion ?? move.piece]! >= VALUE[move.captured]!;
}

/** Under the win-chance bar when the threat isn't the recorded reply: the drop doesn't prove it happened. */
export function swingNote(story: Story | null): string | undefined {
  if (!story?.reply || story.consequence === "quiet" || !hypothetical(story)) return undefined;
  return "The engine rates your move before your opponent replies.";
}

/** Why a reply is only a threat, for labels: "not played in the game" and its siblings. */
export function threatNote(story: Story): string {
  switch (story.record) {
    case "differs": return "not played in the game";
    case "ended": return "the game ended before any reply";
    default: return "not checked against the game record";
  }
}

/**
 * One short line for a headline: what the move allowed, naming both sides. On a guarded practice
 * position it names only what is at stake (your outlined pieces and the kind of threat), never
 * the attacking piece, its squares or notation.
 */
export function headline(story: Story): string {
  const { reply, consequence, targets } = story;
  if (!reply) return moveCaption(story.played, story.owner[0] as "w" | "b");
  const yours = (target: Target) => `your ${pieceWord(target.piece)}`;
  if (canTradeBack(story)) {
    if (story.guarded) return `You could trade ${yours(targets[0]!)}.`;
    return `${reply.san} ${hypothetical(story) ? "would allow" : "allowed"} a trade. You could take back.`;
  }
  if (story.guarded) {
    switch (consequence) {
      case "mate": return "That allowed checkmate in one.";
      case "fork": return `That allowed a fork of ${yours(targets[0]!)} and ${pieceWord(targets[1]!.piece)}.`;
      case "capture": return `That left ${yours(targets[0]!)} open to capture.`;
      case "attack": return `That left ${yours(targets[0]!)} open to attack.`;
      case "check": return "That allowed a check on your king.";
      default: return moveCaption(story.played, story.owner[0] as "w" | "b");
    }
  }
  if (unevenExchange(story) && reply.captured) {
    return `Even taking back would trade your ${pieceWord(reply.captured)} for their ${pieceWord(reply.piece)}.`;
  }
  if (consequence === "mate") return hypothetical(story) ? `That allowed checkmate: ${reply.san}.` : `That let them checkmate: ${reply.san}.`;
  if (hypothetical(story)) {
    // Said as the threat it was: the game went another way.
    switch (consequence) {
      case "fork": return `That allowed ${reply.san}, a fork of ${yours(targets[0]!)} and ${pieceWord(targets[1]!.piece)}.`;
      case "capture": return `That allowed ${reply.san}, taking ${yours(targets[0]!)}.`;
      case "attack": return `That allowed ${reply.san}, attacking ${yours(targets[0]!)}.`;
      case "check": return `That allowed ${reply.san}, checking your king.`;
      default: return moveCaption(story.played, story.owner[0] as "w" | "b");
    }
  }
  const their = `their ${pieceWord(reply.piece)}`;
  switch (consequence) {
    case "fork": return `That let ${their} fork ${yours(targets[0]!)} and ${pieceWord(targets[1]!.piece)}.`;
    case "capture": return `That let ${their} take ${yours(targets[0]!)}.`;
    case "attack": return `That let ${their} attack ${yours(targets[0]!)}.`;
    case "check": return `That let ${their} check your king.`;
    default: return moveCaption(story.played, story.owner[0] as "w" | "b");
  }
}

/** The sentence under the board. The headline already says what happened; this says where. */
export function detail(story: Story): string {
  const { reply, consequence, targets } = story;
  if (!reply) return "";
  if (story.guarded) {
    if (!targets.length) {
      if (consequence === "mate") return "Find the mating move, then show the threat.";
      if (consequence === "check") return "Find the checking move, then show the threat.";
      return "Their reply stays hidden until you show the threat.";
    }
    return `Outlined: your ${both(targets, named)}. Find the move that hits ${targets.length > 1 ? "both" : "it"}, then show the threat.`;
  }
  const done = story.record === "followed";
  const would = (past: string, verb: string) => done ? past : `would ${verb}`;
  const check = consequence !== "mate" && /\+$/.test(reply.san) ? " with check" : "";
  let sentence: string;
  switch (consequence) {
    case "mate": sentence = `${reply.san} from ${reply.from} ${done ? "was" : "would be"} checkmate.`; break;
    case "fork": sentence = `${reply.san} from ${reply.from} ${would("forked", "fork")} your ${both(targets, named)}.`; break;
    case "capture": sentence = `${reply.san} ${would("took", "take")} your ${pieceWord(reply.captured!)} on ${takenSquare(reply)}${check}.`; break;
    case "attack": sentence = `${reply.san} from ${reply.from} ${would("attacked", "attack")} your ${named(targets[0]!)}${check}.`; break;
    case "check": sentence = `${reply.san} from ${reply.from} ${would("checked", "check")} your king${story.capturable ? ", though you could take that piece" : ""}.`; break;
    default: sentence = `The engine’s reply ${done ? "was" : "would be"} ${reply.san}.`;
  }
  if (canTradeBack(story) || unevenExchange(story)) {
    const recapture = new Chess(reply.after).moves({ verbose: true })
      .find(move => move.captured && move.to === reply.to);
    if (recapture) sentence += ` Your ${pieceWord(recapture.piece)} on ${recapture.from} could take back with ${recapture.san}.`;
  }
  if (story.record === "differs" && story.actual) sentence += ` ${actualSentence(story, story.actual)}`;
  else if (story.record === "ended") sentence += " The game ended before they replied.";
  else if (story.record === "unknown") sentence += " Their actual reply couldn’t be checked against the game record.";
  return sentence;
}

/**
 * What the move actually played did, in one sentence, checked by replaying it: what it took or
 * checked, and which of the threat's targets it left alone ("checked your king but did not fork
 * your queen").
 */
function actualSentence(story: Story, actual: Move): string {
  const lead = `In the game they played ${actual.san} instead`;
  let after: Chess;
  try { after = new Chess(actual.after); } catch { return `${lead}.`; }
  if (after.isCheckmate()) return `${lead}, which was checkmate.`;
  const did: string[] = [];
  if (actual.captured) did.push(`took your ${pieceWord(actual.captured)}`);
  if (after.inCheck()) did.push("checked your king");
  const hit = new Set(hits(after, actual).map(target => target.square));
  const took = actual.captured ? takenSquare(actual) : undefined;
  const verb: Partial<Record<Consequence, string>> = { fork: "fork", attack: "attack", capture: "take" };
  let missed = "";
  if (story.consequence === "mate") missed = "did not give checkmate";
  else if (story.consequence === "check" && !after.inCheck()) missed = "did not check your king";
  else if (story.consequence && verb[story.consequence]) {
    const left = story.targets.filter(target => story.consequence === "capture" ? target.square !== took : !hit.has(target.square));
    if (left.length) missed = `did not ${verb[story.consequence]} your ${left.map(target => pieceWord(target.piece)).join(" and ")}`;
  }
  const done = did.join(" and ");
  if (done && missed) return `${lead}, which ${done} but ${missed}.`;
  if (done || missed) return `${lead}, which ${done || missed}.`;
  return `${lead}.`;
}

/**
 * Whether a sentence (an engine explanation, say) gives away a guarded reply: its notation,
 * either of its squares, or the attacking piece by name. Such sentences wait for the reveal.
 */
export function revealsReply(story: Story, text: string): boolean {
  const reply = story.reply;
  if (!story.guarded || !reply) return false;
  // Squares also count inside coordinate notation such as "e4f6" or "e4-f6".
  const squares = new RegExp(`(?<![a-h])(?:${reply.from}|${reply.to})(?![0-9])`);
  // Any mention of the attacking piece's kind that isn't one of your own pieces: "White’s knight", "knight-fork", "Knights".
  const piece = new RegExp(`(?<!\\byour )\\b${pieceWord(reply.piece)}`, "i");
  const san = plainSan(reply.san);
  return text.includes(san) || text.includes(san.replace(/x/, "")) || squares.test(text) || piece.test(text);
}

/** Board text for screen readers, one state at a time. */
export function describe(story: Story, step: Step): string {
  const side = story.owner === "black" ? "Black" : "White";
  const outlined = story.targets.length ? `Outlined: your ${both(story.targets, named)}` : "";
  if (step === "before") return `Position before ${story.played.san}, ${side} at the bottom.`;
  if (step === "played") {
    const reply = story.reply && !story.guarded && story.consequence !== "quiet" ? story.reply : undefined;
    const parts = [`After your ${story.played.san}, ${side} at the bottom`,
      ...(reply ? [`Arrow: ${hypothetical(story) ? "the threat" : "their"} ${reply.san} from ${reply.from} to ${reply.to}`] : []),
      ...(story.reply ? [outlined].filter(Boolean) : [])];
    return `${parts.join(". ")}.`;
  }
  const after = hypothetical(story) ? `After the threat ${story.reply?.san ?? ""}, ${threatNote(story)}`
    : `After their ${story.reply?.san ?? ""}`;
  return `${after}, ${side} at the bottom${outlined ? `. ${outlined}` : ""}.`;
}

export type Step = "before" | "played" | "reply";
