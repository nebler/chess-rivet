import { gradeName } from "./vocab.ts";
import type { Destination } from "./boardTargets.ts"
import { boardGrip, dragging, gripOffsetY, navigateBoard, type BoardGrip } from "./boardGrip.ts"
import { attachMarks, buildArrow, pos } from "./marks.ts"
import { Component, Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Chess } from "chess.js"
import { Effect, Queue, Schema, Stream } from "effect"
import "./board.css"

export type Tone = "good" | "bad" | "threat" | "history"
export interface Arrow { readonly from: string; readonly to: string; readonly tone: Tone }

/** Board gestures and keyboard selection. */
export type BoardEvent =
  | { readonly _tag: "Deselect" }
  | { readonly _tag: "Tap"; readonly square: string }
  | { readonly _tag: "Lift"; readonly from: string }
  | { readonly _tag: "Drop"; readonly from: string; readonly to: string | null }

export interface BoardInput<M> {
  readonly pointer: (event: BoardEvent) => M
  /** A keyboard "click" (Enter or Space on a focused square) */
  readonly key: (square: string) => M
}

/**
 * Pointer handling for the board, in one place. The board captures the pointer on press, so every
 * browser and touch screen sends the rest of the gesture here, and the square under the pointer is
 * computed from the board's own box.
 */
const TrackPointer = Mount.makeStream("TrackPointer", {}, (node: HTMLElement) =>
  Stream.callback<BoardEvent>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const squareAt = (x: number, y: number, r: DOMRect) => {
          const col = Math.floor(((x - r.left) / r.width) * 8)
          const row = Math.floor(((y - r.top) / r.height) * 8)
          if (col < 0 || col > 7 || row < 0 || row > 7) return null
          const flipped = node.dataset.flipped === "true"
          const file = flipped ? 7 - col : col
          const rank = flipped ? row + 1 : 8 - row
          return FILES[file]! + String(rank)
        }
        type Press = BoardGrip & {
          id: number; square: string; box: DOMRect
          cell: HTMLElement; piece: HTMLImageElement | null; wasSelected: boolean; lifted: boolean
        }
        let press: Press | null = null
        // Highlight the legal square under a dragged piece. Pointer capture pins :hover to the board, so it is set here.
        let over: string | null = null
        const markOver = (square: string | null) => {
          if (square === over) return
          if (over) node.querySelector(`[data-square="${over}"]`)?.removeAttribute("data-over")
          over = square
          if (square) node.querySelector(`[data-square="${square}"]`)?.setAttribute("data-over", "")
        }
        const release = (p: Press) => {
          press = null
          markOver(null)
          p.cell.removeAttribute("data-pressed")
          if (p.lifted && p.piece) {
            // A legal move replaces the source sprite. Otherwise let this one settle home.
            p.piece.classList.remove("bd-lifted", "touch-lift")
            p.piece.style.removeProperty("translate")
            p.piece.style.removeProperty("--lift-scale")
          }
        }
        const down = (e: PointerEvent) => {
          if (press || e.button !== 0 || node.dataset.playable !== "true") return
          const box = node.getBoundingClientRect()
          const square = squareAt(e.clientX, e.clientY, box)
          if (!square) return
          const cell = node.querySelector<HTMLButtonElement>(`[data-square="${square}"]`)
          if (!cell) return
          const piece = cell.dataset.own === "true" ? cell.querySelector<HTMLImageElement>(".bd-piece:not(.bd-ghost)") : null
          const { x, y } = pos(square, node.dataset.flipped === "true")
          // Keep the roving tab stop on the touched square without painting the keyboard focus ring.
          cell.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
          // Press feedback lands on pointer-down, straight in the DOM, before any model round trip.
          cell.setAttribute("data-pressed", "")
          const wasSelected = cell.getAttribute("aria-pressed") === "true"
          press = { id: e.pointerId, ...boardGrip(e, box, x, y), square, piece, wasSelected, lifted: false, box, cell }
          node.setPointerCapture(e.pointerId)
          e.preventDefault()
          // Show legal moves on contact. Only a destination or square answer waits for release.
          if (piece && !wasSelected) Queue.offerUnsafe(queue, { _tag: "Tap", square })
        }
        const move = (e: PointerEvent) => {
          if (!press || e.pointerId !== press.id || !press.piece) return
          if (!press.lifted) {
            if (!dragging(press, e)) return
            press.lifted = true
            press.piece.classList.add("bd-lifted")
            press.piece.classList.toggle("touch-lift", press.touch)
            Queue.offerUnsafe(queue, { _tag: "Lift", from: press.square })
          }
          // Lift and drop change chess state. Pointer motion only moves one sprite.
          press.piece.style.translate = `${e.clientX - press.originX}px ${gripOffsetY(press, e.clientY, press.box, press.piece)}px`
          markOver(squareAt(e.clientX, e.clientY, press.box))
        }
        const up = (e: PointerEvent) => {
          if (!press || e.pointerId !== press.id) return
          const p = press
          // A flick can reach pointerup without a move event. Commit it without flashing a lift.
          const dropped = p.piece && (p.lifted || dragging(p, e))
          const to = squareAt(e.clientX, e.clientY, p.box)
          release(p)
          if (dropped) Queue.offerUnsafe(queue, { _tag: "Drop", from: p.square, to })
          else if (!p.piece && to === p.square) Queue.offerUnsafe(queue, { _tag: "Tap", square: p.square })
          else if (p.wasSelected) Queue.offerUnsafe(queue, { _tag: "Deselect" })
        }
        const cancel = (e: PointerEvent) => {
          if (!press || e.pointerId !== press.id) return
          if (press.piece) Queue.offerUnsafe(queue, { _tag: "Deselect" })
          release(press)
        }
        const activeSquare = (e: FocusEvent) => {
          const square = e.target as HTMLElement
          if (!square.matches("button[data-square]")) return
          node.querySelector("button[tabindex='0']")?.setAttribute("tabindex", "-1")
          square.tabIndex = 0
        }
        const navigate = (e: KeyboardEvent) => {
          const button = e.target as HTMLButtonElement
          if (!button.dataset.square || e.altKey || e.ctrlKey || e.metaKey) return
          if (e.key === "Escape" && node.dataset.playable === "true") {
            e.preventDefault()
            if (press) {
              const { id } = press
              release(press)
              if (node.hasPointerCapture(id)) node.releasePointerCapture(id)
            }
            Queue.offerUnsafe(queue, { _tag: "Deselect" })
            return
          }
          navigateBoard(e, button.parentElement!.children, button, !!press)
        }
        node.addEventListener("keydown", navigate)
        node.addEventListener("focusin", activeSquare)
        node.addEventListener("lostpointercapture", cancel)
        node.addEventListener("pointerdown", down)
        node.addEventListener("pointermove", move)
        node.addEventListener("pointerup", up)
        node.addEventListener("pointercancel", cancel)
        return () => {
          node.removeEventListener("keydown", navigate)
          node.removeEventListener("focusin", activeSquare)
          node.removeEventListener("lostpointercapture", cancel)
          node.removeEventListener("pointerdown", down)
          node.removeEventListener("pointermove", move)
          node.removeEventListener("pointerup", up)
          node.removeEventListener("pointercancel", cancel)
        }
      }),
      (cleanup) => Effect.sync(cleanup)
    ))
)

const FILES = "abcdefgh"

/** Expand the board part of a FEN into 64 cells, a8..h8, a7..h1. */
const cells = (fen: string): Array<string | null> =>
  fen.split(" ")[0]!.split("/").flatMap((row) =>
    [...row].flatMap((c) => (/\d/.test(c) ? Array.from({ length: Number(c) }, () => null) : [c]))
  )

const pieceSrc = (p: string) => `/drills/pieces/${p === p.toUpperCase() ? "w" : "b"}${p.toUpperCase()}.svg`
const PIECE_NAME: Record<string, string> = { k: "king", q: "queen", r: "rook", b: "bishop", n: "knight", p: "pawn" }

// Arrow colours after Chess.com's Game Review: green = better move, red = problem, orange = threat/idea.
const TONE_COLOR: Record<Tone, string> = { good: "var(--board-good)", bad: "var(--board-bad)", threat: "var(--board-idea)", history: "var(--board-ink)" }

export type Badge = "best" | "good" | "inaccuracy" | "mistake" | "blunder"
const BADGE: Record<Badge, { glyph: string; color: string; textColor: string; label: string }> = {
  best: { glyph: "star", color: "var(--good)", textColor: "var(--s-on)", label: gradeName.best },
  good: { glyph: "check", color: "var(--s-tactic)", textColor: "var(--s-on)", label: gradeName.good },
  inaccuracy: { glyph: "?!", color: "var(--s-mistake)", textColor: "var(--s-on)", label: gradeName.inaccuracy },
  mistake: { glyph: "?", color: "var(--s-mistake)", textColor: "var(--s-on)", label: gradeName.mistake },
  blunder: { glyph: "??", color: "var(--mistake)", textColor: "var(--s-on)", label: gradeName.blunder }
}

type PositionStatus =
  | { readonly kind: "normal"; readonly checkedKing: string | null }
  | {
    readonly kind: "checkmate"
    readonly loserKing: string
    readonly winnerKing: string
    readonly winner: "w" | "b"
    readonly score: "1–0" | "0–1"
  }
  | { readonly kind: "stalemate"; readonly kingSquare: string; readonly otherKingSquare: string }

const inspectPosition = (fen: string): PositionStatus => {
  try {
    const c = new Chess(fen)
    let wk: string | null = null
    let bk: string | null = null
    for (const row of c.board()) {
      for (const sq of row) {
        if (sq && sq.type === "k") {
          if (sq.color === "w") wk = sq.square as string
          else bk = sq.square as string
        }
      }
    }
    if (c.isCheckmate() && wk && bk) {
      const loser = c.turn()
      return {
        kind: "checkmate",
        loserKing: loser === "w" ? wk : bk,
        winnerKing: loser === "w" ? bk : wk,
        winner: loser === "w" ? "b" : "w",
        score: loser === "w" ? "0–1" : "1–0"
      }
    }
    if (c.isStalemate() && wk && bk) {
      const turn = c.turn()
      return {
        kind: "stalemate",
        kingSquare: turn === "w" ? wk : bk,
        otherKingSquare: turn === "w" ? bk : wk
      }
    }
    if (c.inCheck()) {
      return { kind: "normal", checkedKing: c.turn() === "w" ? wk : bk }
    }
    return { kind: "normal", checkedKing: null }
  } catch {
    return { kind: "normal", checkedKing: null }
  }
}

/** Sweep a band along the arrow, with enough width to cover its head and outline. */
const revealBand = (from: ReturnType<typeof pos>, to: ReturnType<typeof pos>, length: number) => {
  const angle = Math.atan2(to.y - from.y, to.x - from.x)
  const point = (along: number, across: number) =>
    `${(from.x + .5 + along * Math.cos(angle) - across * Math.sin(angle)) * 12.5}% ${(from.y + .5 + along * Math.sin(angle) + across * Math.cos(angle)) * 12.5}%`
  // The band starts just behind the tail and, once open, ends just past the tip, so the outline is never cut.
  const far = length === 0 ? -.1 : length + .15
  return `polygon(${point(-.1, -1)},${point(far, -1)},${point(far, 1)},${point(-.1, 1)})`
}

/**
 * The same reveal for a knight's bent arrow: an L-shaped clip that opens along the first leg,
 * then along the second. Three polygons with the same six corners, so they interpolate.
 */
const revealBend = (from: ReturnType<typeof pos>, to: ReturnType<typeof pos>) => {
  const dx = to.x - from.x, dy = to.y - from.y
  const longFirst = Math.abs(dy) === 2
  // The first leg runs along the long side, as buildArrow draws it.
  const u1 = longFirst ? { x: 0, y: Math.sign(dy) } : { x: Math.sign(dx), y: 0 }
  const u2 = longFirst ? { x: Math.sign(dx), y: 0 } : { x: 0, y: Math.sign(dy) }
  const start = { x: from.x + .5, y: from.y + .5 }
  const half = .32
  const at = (along1: number, along2: number) =>
    `${(start.x + along1 * u1.x + along2 * u2.x) * 12.5}% ${(start.y + along1 * u1.y + along2 * u2.y) * 12.5}%`
  const shape = (lead: number, turn: number) => {
    const inner = Math.min(lead, 2 - half)
    return `polygon(${at(-.1, -half)},${at(lead, -half)},${at(lead, turn)},${at(inner, turn)},${at(inner, half)},${at(-.1, half)})`
  }
  return { start: shape(-.1, half), mid: shape(2 + half, half), end: shape(2 + half, 1.15) }
}

/**
 * The player's own marks, as on Chess.com: right-drag draws an arrow, right-click rings a square,
 * the same gesture again removes it, and any left click clears them all. They live in the DOM only
 * (no model round trip) and are wiped when the position changes.
 */
const UserMarks = Mount.make("BoardUserMarks", { args: { fen: Schema.String, flipped: Schema.Boolean } },
  (node: SVGSVGElement, args, changes) => {
    let flipped = args.flipped
    let fen = args.fen
    let marks: ReturnType<typeof attachMarks> | undefined
    const attach = () => {
      if (!marks && node.parentElement) marks = attachMarks(node, flipped)
    }
    attach()
    const frame = marks ? 0 : requestAnimationFrame(attach)
    return changes.pipe(
      Stream.runForEach((next) => Effect.sync(() => {
        if (next.fen !== fen || flipped !== next.flipped) marks?.clear()
        if (next.flipped !== flipped) {
          marks?.dispose()
          marks = undefined
        }
        flipped = next.flipped
        fen = next.fen
        attach()
      })),
      Effect.ensuring(Effect.sync(() => { cancelAnimationFrame(frame); marks?.dispose() })),
      Effect.as(Component.noop)
    )
  })

const badgePosStyle = (x: number, y: number, bg: string, fg: string) =>
  `background:${bg};color:${fg};right:${x === 7 ? "2%" : "-5%"};top:${y === 0 ? "2%" : "-5%"}`

const BadgeIcon = <M>(h: Html.H<M>, glyph: string) => {
  if (glyph === "star") {
    return h.svg
      .attr("viewBox", "0 0 16 16")
      .class("h-[62%] w-[62%]")
      .attr("aria-hidden", "true")
      .children(
        h.path
          .attr("d", "M8 1.5l1.95 4.02 4.43.62-3.22 3.12.77 4.41L8 11.58l-3.93 2.09.77-4.41-3.22-3.12 4.43-.62L8 1.5z")
          .attr("fill", "currentColor")
      )
  }
  if (glyph === "check") {
    return h.svg
      .attr("viewBox", "0 0 16 16")
      .class("h-[62%] w-[62%]")
      .attr("aria-hidden", "true")
      .children(
        h.path
          .attr("d", "M3.2 8.4l3.1 3.1 6.5-6.8")
          .attr("fill", "none")
          .attr("stroke", "currentColor")
          .attr("stroke-width", "2.4")
          .attr("stroke-linecap", "round")
          .attr("stroke-linejoin", "round")
      )
  }
  if (glyph === "crown") {
    return h.svg
      .attr("viewBox", "0 0 16 16")
      .class("h-[62%] w-[62%]")
      .attr("aria-hidden", "true")
      .children(
        h.path
          .attr("d", "M2.2 12.2h11.6l.8-6.4-3.3 2.3L8 3.6 4.7 8.1 1.4 5.8l.8 6.4z")
          .attr("fill", "currentColor")
      )
  }
  return glyph
}

type Move = { readonly from: string; readonly to: string }
/** How a piece reaches its square in this render: offset in squares, timing in ms. */
type Motion = { readonly dx: number; readonly dy: number; readonly delay: number; readonly duration: number }

/** Longer trips take a little longer, so a rook across the board doesn't outrun a pawn push. */
const travel = (dx: number, dy: number) => Math.round(Math.min(165, 82 + 28 * Math.sqrt(Math.hypot(dx, dy))))
/** The pause between a move and the reply that arrived with it. Matches --m-beat. */
const BEAT = 195

const isCastle = (fen: Array<string | null>, move: Move) => {
  const fromFile = FILES.indexOf(move.from[0]!)
  const toFile = FILES.indexOf(move.to[0]!)
  const rank = move.to[1]!
  if (move.from[1] !== rank || Math.abs(toFile - fromFile) !== 2) return null
  const king = fen[(8 - Number(rank)) * 8 + toFile] ?? fen[(8 - Number(rank)) * 8 + fromFile]
  if (!king || king.toLowerCase() !== "k") return null
  const kingside = toFile === 6 || fromFile === 6
  const corner = (kingside ? "h" : "a") + rank
  const inner = (kingside ? "f" : "d") + rank
  return toFile === 4 ? { from: inner, to: corner } : { from: corner, to: inner }
}

/**
 * A stateless board. With `input` it is playable by dragging or by tapping a piece and then a
 * square; `slide` animates the piece that just arrived; `arrows` draw over it.
 */
export const Board = <M>(h: Html.H<M>, o: {
  readonly fen: string
  readonly flipped: boolean
  readonly selected: string | null
  readonly targets?: ReadonlyMap<string, Destination>
  readonly lastMove: Move | null
  readonly rays?: ReadonlyArray<{ from: string; to: string; through?: boolean; broken?: boolean }>
  readonly arrows: ReadonlyArray<Arrow>
  readonly arrowReveal?: string
  readonly drag: { readonly from: string } | null
  /** Animate the last move's piece sliding in (off for a piece the user just dropped there) */
  readonly slide: boolean
  /** A move-quality badge on a square, as Game Review shows on the destination square */
  readonly badge: { readonly square: string; readonly kind: Badge } | null
  /** A square to point out with a subtle ring, such as the piece a hint says to move */
  readonly marked?: readonly string[]
  readonly hint?: string | null
  /** Keep square focus while waiting for the server or showing a result. */
  readonly readOnly?: boolean
  /** A tap names a square or exits replay, without picking up a piece. */
  readonly squareOnly?: boolean
  readonly input: BoardInput<M> | null
  /** A move played just before `lastMove` that this render also shows arriving; the last move then waits a beat. */
  readonly before?: Move | null
  /** A move just taken back: the piece on `from` slides home from `to`, and a captured piece fades back in. */
  readonly back?: Move | null
  /** Use the legal position while submitting so captures, castling and promotion land in one frame. */
  readonly previousFen?: string | undefined
  readonly pending?: (Move & { readonly slide: boolean; readonly after?: string }) | null
  /** A verdict on the last attempt: a green glow, or a red glow with a short shake. */
  readonly verdict?: "good" | "bad" | null
  /** Waiting for a position: squares only, breathing softly, same size as the real board. */
  readonly loading?: boolean
}) => {
  const submitted = o.readOnly ? o.pending?.after : undefined
  const board = cells(submitted ?? o.fen)
  const dragging = o.drag !== null
  const pending = !submitted && o.pending && board[(8 - Number(o.pending.from[1])) * 8 + FILES.indexOf(o.pending.from[0]!)]
    ? o.pending : null
  const pendingPiece = pending ? board[(8 - Number(pending.from[1])) * 8 + FILES.indexOf(pending.from[0]!)]! : null
  const squares = Array.from({ length: 64 }, (_, i) => {
    const x = i % 8
    const y = Math.floor(i / 8)
    const file = o.flipped ? 7 - x : x
    const rank = o.flipped ? y + 1 : 8 - y
    const name = FILES[file]! + String(rank)
    const real = board[(8 - rank) * 8 + file] ?? null
    return { x, y, name, real, piece: pending && pending.to === name ? pendingPiece : real }
  })
  const input = o.input
  const playable = input !== null && !o.readOnly
  const toMove = o.fen.split(" ")[1]
  const status = inspectPosition(submitted ?? o.fen)

  // Work out which pieces travel in this render, and when.
  const motions = new Map<string, Motion>()
  const slideIn = (move: Move, delay: number) => {
    const a = pos(move.from, o.flipped)
    const b = pos(move.to, o.flipped)
    const dx = a.x - b.x
    const dy = a.y - b.y
    motions.set(move.to, { dx, dy, delay, duration: travel(dx, dy) })
    const rook = isCastle(board, move)
    if (rook) {
      const ra = pos(rook.from, o.flipped)
      const rb = pos(rook.to, o.flipped)
      motions.set(rook.to, { dx: ra.x - rb.x, dy: ra.y - rb.y, delay, duration: travel(ra.x - rb.x, 0) })
    }
  }
  // Keep these motions while the user drags. Dropping the class mid-drag and adding it back on release
  // restarts the CSS animation, which replays the opponent's last move whenever the position is unchanged
  // (an illegal drop, a drop back home, or a move still waiting for the server).
  // A reply that captured the piece of the move before it would hide that move, so skip the lead move then.
  const lead = o.slide && o.before && o.lastMove && o.before.to !== o.lastMove.to ? o.before : null
  if (lead) slideIn(lead, 0)
  if (o.slide && o.lastMove) slideIn(o.lastMove, lead ? BEAT : 0)
  if (o.back) slideIn({ from: o.back.to, to: o.back.from }, 0)
  if (o.pending?.slide) slideIn(o.pending, 0)
  // The actual position changes immediately. Keep only the disappearing artwork
  // until the sliding piece reaches the capture, including en passant.
  const prior = submitted ? o.fen : o.previousFen
  const arriving = o.pending ?? o.lastMove
  const captureTime = arriving && motions.get(arriving.to)
  const previous = prior && captureTime ? cells(prior) : null
  const reappear = o.back ? o.back.to : null

  // Deduplicate arrows on the same from->to pair and enforce max 3.
  const arrows: Array<Arrow> = []
  const seenArrows = new Set<string>()
  for (const a of o.arrows) {
    const key = `${a.from}-${a.to}`
    if (seenArrows.has(key)) continue
    seenArrows.add(key)
    arrows.push(a)
    if (arrows.length === 3) break
  }
  // Arrows begin drawing once the pieces have landed.
  const arrowDelay = Math.max(0, ...[...motions.values()].map((m) => m.delay + m.duration - 60))

  // Pin the result pill to the board edge away from the king it is about, so it never covers the mate.
  // The user plays the colour at the bottom: White unless the board is flipped.
  const userColor = o.flipped ? "b" : "w"
  const resultPillClass = (() => {
    const king = status.kind === "checkmate" ? status.loserKing : status.kind === "stalemate" ? status.kingSquare : null
    const other = status.kind === "checkmate" ? status.winnerKing : status.kind === "stalemate" ? status.otherKingSquare : null
    if (king === null) return "bottom-[4%] left-1/2 -translate-x-1/2"
    const top = pos(king, o.flipped).y >= 4
    // If the other king stands on that edge, slide the pill to the far side so it covers neither king.
    const o2 = other === null ? null : pos(other, o.flipped)
    const sideways = o2 !== null && (top ? o2.y <= 1 : o2.y >= 6)
    const horizontal = !sideways ? "left-1/2 -translate-x-1/2" : o2!.x < 4 ? "right-[3%]" : "left-[3%]"
    return `${top ? "top-[4%]" : "bottom-[4%]"} ${horizontal}`
  })()

  const root = h.div
    .class(
      `board bd relative aspect-square w-full select-none overflow-hidden ` +
        `${playable ? "playable" : ""} ${dragging ? "is-dragging cursor-grabbing" : ""} ` +
        `${o.verdict === "bad" ? "bd-shake" : ""} ${o.loading ? "bd-loading" : ""}`
    )
    .attr("data-flipped", o.flipped ? "true" : "false")
    .attr("role", input ? "group" : "img")
    .attr("aria-label", o.loading ? "Loading position" : `Chessboard, ${o.flipped ? "Black" : "White"} at the bottom${input ? ". Use arrow keys to navigate." : ""}${playable ? " Enter or Space selects, Escape clears the selection." : ""}`)
    .attr("aria-busy", o.loading ? "true" : undefined)
    .attr("data-playable", playable ? "true" : "false")
  const mounted = input ? root.onMount(TrackPointer().pipe(Mount.map(input.pointer))) : root

  return mounted.children(
    h.div.class("grid grid-cols-8 grid-rows-8 absolute inset-0").children(
      squares.map(({ x, y, name, piece, real }) => {
        const dark = (x + y) % 2 === 1
        const isLast = o.lastMove !== null && (o.lastMove.from === name || o.lastMove.to === name)
        const isSelected = o.selected === name
        const target = o.targets?.get(name)
        const motion = motions.get(name)
        const lifted = o.drag !== null && o.drag.from === name
        const priorPiece = previous?.[(8 - Number(name[1])) * 8 + FILES.indexOf(name[0]!)]
        const taken = priorPiece && arriving && name !== arriving.from && priorPiece !== real &&
          (name === arriving.to || (name === arriving.to[0]! + arriving.from[1] && !real && priorPiece.toLowerCase() === "p"))
        const ghost = pending !== null && pending.from === name && !lifted
        const label = real ? `${name}, ${real === real.toUpperCase() ? "white" : "black"} ${PIECE_NAME[real.toLowerCase()]}` : name
        const own = !o.squareOnly && !!real && (real === real.toUpperCase() ? "w" : "b") === toMove
        const isChecked = status.kind === "normal" && status.checkedKing === name
        const isMated = status.kind === "checkmate" && status.loserKing === name
        const isWinnerKing = status.kind === "checkmate" && status.winnerKing === name
        const isStalemateKing = status.kind === "stalemate" && (status.kingSquare === name || status.otherKingSquare === name)

        const closed = status.kind === "stalemate" && !real &&
          Math.max(Math.abs(pos(status.kingSquare, o.flipped).x - x), Math.abs(pos(status.kingSquare, o.flipped).y - y)) === 1

        // Move-quality badge takes precedence on its square; king result badges appear on the kings.
        const squareBadge = o.badge && o.badge.square === name
          ? {
            key: `badge-${o.badge.kind}-${o.fen}`,
            label: `Move quality: ${BADGE[o.badge.kind].label}`,
            color: BADGE[o.badge.kind].color,
            textColor: BADGE[o.badge.kind].textColor,
            glyph: BADGE[o.badge.kind].glyph
          }
          : isMated
          ? { key: `mate-loser-${o.fen}`, label: "Checkmated", color: "var(--mistake)", textColor: "var(--s-on)", glyph: "#" }
          : isWinnerKing
          ? { key: `mate-winner-${o.fen}`, label: "Winner", color: "var(--good)", textColor: "var(--s-on)", glyph: "crown" }
          : isStalemateKing
          ? { key: `stalemate-${name}-${o.fen}`, label: "Stalemate", color: "var(--s-mate)", textColor: "var(--s-on)", glyph: "½" }
          : null
        // The badge waits for its piece to land.
        const badgeDelay = (motion ? motion.delay + motion.duration : 0) + 40

        const cell = input
          ? h.button
            .attr("type", "button")
            .attr("tabindex", x === 0 && y === 0 ? "0" : "-1")
            .attr("aria-label", `${label}${target === "capture" ? ", capture" : ""}${target ? ", legal destination" : ""}${isLast ? ", last move" : ""}${isChecked ? ", in check" : ""}`)
            .attr("aria-pressed", playable && own ? (isSelected ? "true" : "false") : undefined)
            .attr("aria-disabled", playable ? undefined : "true")
            // Pointer input goes through TrackPointer; this is for Enter and Space only.
            .on("click", (p) => (playable && !p.pointerType && !document.documentElement.hasAttribute("data-drawing") ? input.key(name) : undefined))
          : h.div.attr("role", "img").attr("aria-label", label)

        return cell
          .key(name)
          .attr("data-square", name)
          .attr("data-own", own ? "true" : "false")
          .class(
            `square bd-sq relative ${dark ? "bd-dark" : "bd-light"} ` +
              `${playable ? (own ? "cursor-grab" : target ? "cursor-pointer" : "cursor-default") : ""} ` +
              (target ? "is-target " : "") + (own ? "bd-own " : "")
          )
          .children(
            isSelected
              ? h.span.key("sel").class("bd-tint bd-sel pointer-events-none absolute inset-0")
              : isLast
              ? h.span.key("last").class("bd-tint bd-last pointer-events-none absolute inset-0")
              : null,
            isChecked
              ? h.span.key(`check-${o.fen}`).class("bd-check pointer-events-none absolute inset-0")
              : null,
            isMated
              ? h.span.key(`mated-${o.fen}`).class("bd-mated pointer-events-none absolute inset-0")
              : null,
            o.hint === name
              ? h.span.key("hint").class("bd-hint pointer-events-none absolute inset-[4%] rounded-full")
              : null,
            target
              ? target === "capture"
                ? h.span.key("ring").attr("aria-hidden", "true").class("bd-ring pointer-events-none absolute")
                : h.span.key("dot").attr("aria-hidden", "true").class("bd-dot pointer-events-none absolute")
              : null,
            x === 0
              ? h.span.key("rank").class("bd-coord bd-rank pointer-events-none absolute leading-none").children(name[1]!)
              : null,
            y === 7
              ? h.span.key("file").class("bd-coord bd-file pointer-events-none absolute leading-none").children(name[0]!)
              : null,
            o.marked?.includes(name) ? h.span.key("covered").attr("aria-hidden", "true")
              .class("bd-covered pointer-events-none absolute inset-0") : null,
            closed ? h.span.key("closed").class("bd-closed pointer-events-none absolute").attr("aria-hidden", "true") : null,
            (ghost || lifted) && piece
              ? h.img
                .key(`ghost-${piece}`)
                .attr("src", pieceSrc(piece))
                .attr("alt", "")
                .attr("draggable", "false")
                .class("bd-piece bd-ghost pointer-events-none absolute inset-0 h-full w-full")
              : null,
            taken && priorPiece && captureTime
              ? h.img.key("taken-" + name).attr("src", pieceSrc(priorPiece)).attr("alt", "").attr("aria-hidden", "true")
                .class("bd-taken pointer-events-none absolute inset-0 h-full w-full")
                .attr("style", `animation-delay:${captureTime.delay + Math.round(captureTime.duration * .55)}ms`)
              : null,
            piece && !ghost
              ? h.img
                // The square is already keyed. Keep stationary pieces through replies and acknowledgements.
                .key(`piece-${piece}`)
                .attr("src", pieceSrc(piece))
                .attr("alt", "")
                .attr("draggable", "false")
                .class(
                  "bd-piece pointer-events-none absolute inset-0 h-full w-full " +
                    (motion ? "bd-slide" : reappear === name ? "bd-reappear" : "")
                )
                .attr(
                  "style",
                  motion
                    ? `--dx:${motion.dx};--dy:${motion.dy};animation-delay:${motion.delay}ms;animation-duration:${motion.duration}ms`
                    : ""
                )
              : null,
            squareBadge
              ? h.span
                .key(squareBadge.key)
                .attr("role", "img")
                .attr("aria-label", squareBadge.label)
                .class("bd-badge pointer-events-none absolute z-30 grid h-[36%] w-[36%] place-items-center rounded-full text-[clamp(9px,1.45vw,14px)] font-extrabold leading-none tracking-[-0.04em]")
                .attr("style", `${badgePosStyle(x, y, squareBadge.color, squareBadge.textColor)};animation-delay:${badgeDelay}ms`)
                .children(BadgeIcon(h, squareBadge.glyph))
              : null
          )
      })
    ),
    arrows.length === 0 && !o.rays?.length
      ? null
      : h.svg
        .attr("viewBox", "0 0 8 8")
        .class("bd-arrows pointer-events-none absolute inset-0 z-20 h-full w-full")
        .attr("aria-hidden", "true")
        .children(
          (o.rays ?? []).flatMap(({ from, to, through, broken }) => {
            const a = pos(from, o.flipped)
            const b = pos(to, o.flipped)
            const dx = b.x - a.x, dy = b.y - a.y
            const length = Math.hypot(dx, dy)
            const point = (t: number) => `${a.x + .5 + dx * t / length} ${a.y + .5 + dy * t / length}`
            if (broken) {
              // Cross the abandoned line, leaving both squares free for the pieces.
              const x = a.x + .5, y = a.y + .5
              const cross = `M${x-.1} ${y-.1}l.2 .2 M${x+.1} ${y-.1}l-.2 .2`
              return [
                h.path.key(from + to).class("bd-guard bd-broken").attr("d", `M${point(.23)} L${point(length-.32)}`),
                h.path.key(from + to + "-edge").class("bd-break-edge").attr("d", cross),
                h.path.key(from + to + "-cross").class("bd-break").attr("d", cross),
              ]
            }
            if (through) {
              // Continue just past the center without pointing to the piece behind it.
              const path = `M${point(.43)} L${point(length + .18)}`
              return [
                h.path.key(from + to + "-guide").class("bd-guide").attr("d", path),
                h.path.key(from + to).class("bd-guard bd-through").attr("d", path),
              ]
            }
            return [h.path.key(from + to).class("bd-guard").attr("d", `M${point(.34)} L${point(length - .17)}`)]
          }),
          arrows.flatMap((a, i) => {
            const from = pos(a.from, o.flipped)
            const to = pos(a.to, o.flipped)
            const occupied = board[(8 - Number(a.to[1])) * 8 + FILES.indexOf(a.to[0]!)]
            const vacated = !board[(8 - Number(a.from[1])) * 8 + FILES.indexOf(a.from[0]!)]
            const ring = o.marked?.includes(a.to)
            const inset = ring ? .52 : occupied ? (arrows.length > 1 ? .44 : .36) : undefined
            const adjacentDiagonal = ring && Math.abs(from.x - to.x) === 1 && Math.abs(from.y - to.y) === 1
            const geom = buildArrow(from, to, Boolean(o.arrowReveal), inset, vacated ? 0 : adjacentDiagonal ? .22 : undefined)
            if (!geom) return []
            if (o.arrowReveal) {
              const length = Math.hypot(to.x - from.x, to.y - from.y)
              return [h.path.key(o.arrowReveal + i).class("bd-arrow bd-arrow-reveal").attr("d", geom.d)
                .attr("style", `fill:${TONE_COLOR[a.tone]};--arrow-start:${revealBand(from, to, 0)};--arrow-end:${revealBand(from, to, length)};animation-delay:${arrowDelay}ms`)]
            }
            // Draw from tail to tip with clip-path only: nothing is laid out or repainted.
            const bent = (Math.abs(from.x - to.x) === 1 && Math.abs(from.y - to.y) === 2) || (Math.abs(from.x - to.x) === 2 && Math.abs(from.y - to.y) === 1)
            const bend = bent ? revealBend(from, to) : null
            const clip = bend
              ? `--arrow-start:${bend.start};--arrow-mid:${bend.mid};--arrow-end:${bend.end}`
              : `--arrow-start:${revealBand(from, to, 0)};--arrow-end:${revealBand(from, to, Math.hypot(to.x - from.x, to.y - from.y))}`
            return [
              h.path
                .key(`${a.from}${a.to}${a.tone}${i}`)
                .class(`bd-arrow bd-arrow-draw${bend ? " bd-arrow-bend" : ""}`)
                .attr("d", geom.d)
                .attr("style", `fill:${TONE_COLOR[a.tone]};${clip};animation-delay:${arrowDelay + i * 70}ms`)
            ]
          })
        ),
    o.loading
      ? null
      : h.svg.key("user-marks")
        .attr("viewBox", "0 0 8 8")
        .class("bd-user-marks pointer-events-none absolute inset-0 z-[21] h-full w-full")
        .attr("aria-hidden", "true")
        .onMount(UserMarks({ fen: o.fen, flipped: o.flipped })),
    o.verdict
      ? h.span.key(`verdict-${o.verdict}`).attr("aria-hidden", "true")
        .class(`bd-verdict bd-verdict-${o.verdict} pointer-events-none absolute inset-0 z-[22]`)
      : null,
    status.kind === "checkmate" || status.kind === "stalemate"
      ? h.div
        .key(`result-${status.kind}-${o.fen}`)
        .class("pointer-events-none absolute inset-0 z-[24]")
        .children(
          h.div
            .attr("role", "status")
            .class(
              `bd-pill absolute flex items-center gap-2 sm:gap-2.5 whitespace-nowrap rounded-full px-2.5 py-1.5 sm:px-4 sm:py-2 ${resultPillClass}`
            )
            .children(
              h.span
                .class(
                  "grid h-6 w-6 shrink-0 place-items-center rounded-full text-[12px] font-extrabold text-[var(--s-on)] " +
                    (status.kind !== "checkmate" ? "bg-[var(--s-mate)]" : status.winner === userColor ? "bg-[var(--good)]" : "bg-[var(--mistake)]")
                )
                .children(status.kind === "checkmate" ? "#" : "½"),
              h.div.class("flex items-baseline gap-2 whitespace-nowrap").children(
                h.span.class("text-[13px] sm:text-[14px] font-semibold tracking-[-0.01em] text-[var(--ink)]").children(
                  status.kind === "checkmate" ? "Checkmate" : "Stalemate"
                ),
                h.span.class("text-[11px] sm:text-[12px] font-medium text-[var(--ink-2)]").children(
                  status.kind !== "checkmate" ? "Draw" : status.winner === userColor ? "You win" : "You were mated"
                )
              ),
              h.span.class("bd-pill-score num ml-0.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold text-[var(--ink)]").children(
                status.kind === "checkmate" ? status.score : "½–½"
              )
            )
        )
      : null
  )
}
