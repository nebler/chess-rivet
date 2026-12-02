import { Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Chess } from "chess.js"
import { Effect, Queue, Stream } from "effect"

export type Tone = "good" | "bad" | "threat"
export interface Arrow { readonly from: string; readonly to: string; readonly tone: Tone }

/** What the pointer did on the board, worked out from coordinates rather than event targets. */
export type BoardEvent =
  | { readonly _tag: "Tap"; readonly square: string }
  | { readonly _tag: "Lift"; readonly from: string }
  | { readonly _tag: "Drag"; readonly dx: number; readonly dy: number }
  | { readonly _tag: "Drop"; readonly from: string; readonly to: string | null }

export interface BoardInput<M> {
  readonly pointer: (event: BoardEvent) => M
  /** A keyboard "click" (Enter or Space on a focused square) */
  readonly key: (square: string) => M
}

/** Pixels the pointer must travel before a press becomes a drag. */
const DRAG_SLOP = 4

/**
 * Pointer handling for the board, in one place. The board captures the pointer on press, so every
 * browser and touch screen sends the rest of the gesture here, and the square under the pointer is
 * computed from the board's own box.
 */
const TrackPointer = Mount.makeStream("TrackPointer", {}, (node: HTMLElement) =>
  Stream.callback<BoardEvent>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const squareAt = (x: number, y: number) => {
          const r = node.getBoundingClientRect()
          const col = Math.floor(((x - r.left) / r.width) * 8)
          const row = Math.floor(((y - r.top) / r.height) * 8)
          if (col < 0 || col > 7 || row < 0 || row > 7) return null
          const flipped = node.dataset.flipped === "true"
          const file = flipped ? 7 - col : col
          const rank = flipped ? row + 1 : 8 - row
          return FILES[file]! + String(rank)
        }
        let press: { id: number; x: number; y: number; square: string; own: boolean; lifted: boolean } | null = null
        const down = (e: PointerEvent) => {
          if (press || e.button !== 0 || node.dataset.playable !== "true") return
          const square = squareAt(e.clientX, e.clientY)
          if (!square) return
          const own = node.querySelector(`[data-square="${square}"]`)?.getAttribute("data-own") === "true"
          node.querySelector<HTMLButtonElement>(`[data-square="${square}"]`)?.focus({ preventScroll: true })
          press = { id: e.pointerId, x: e.clientX, y: e.clientY, square, own, lifted: false }
          node.setPointerCapture(e.pointerId)
          e.preventDefault()
        }
        const move = (e: PointerEvent) => {
          if (!press || e.pointerId !== press.id || !press.own) return
          const dx = e.clientX - press.x
          const dy = e.clientY - press.y
          if (!press.lifted && Math.hypot(dx, dy) < DRAG_SLOP) return
          if (!press.lifted) {
            press.lifted = true
            Queue.offerUnsafe(queue, { _tag: "Lift", from: press.square })
          }
          Queue.offerUnsafe(queue, { _tag: "Drag", dx, dy })
        }
        const up = (e: PointerEvent) => {
          if (!press || e.pointerId !== press.id) return
          const p = press
          press = null
          if (p.lifted) Queue.offerUnsafe(queue, { _tag: "Drop", from: p.square, to: squareAt(e.clientX, e.clientY) })
          else Queue.offerUnsafe(queue, { _tag: "Tap", square: p.square })
        }
        const cancel = (e: PointerEvent) => {
          if (!press || e.pointerId !== press.id) return
          if (press.lifted) Queue.offerUnsafe(queue, { _tag: "Drop", from: press.square, to: null })
          press = null
        }
        const activeSquare = (e: FocusEvent) => {
          const square = e.target as HTMLElement
          if (!square.matches("button[data-square]")) return
          node.querySelector("button[tabindex='0']")?.setAttribute("tabindex", "-1")
          square.tabIndex = 0
        }
        const navigate = (e: KeyboardEvent) => {
          const square = (e.target as HTMLElement).dataset.square
          if (!square || e.altKey || e.ctrlKey || e.metaKey) return
          const flipped = node.dataset.flipped === "true"
          const { x, y } = pos(square, flipped)
          const next = {
            ArrowLeft: [x - 1, y], ArrowRight: [x + 1, y],
            ArrowUp: [x, y - 1], ArrowDown: [x, y + 1],
            Home: [0, y], End: [7, y],
          }[e.key]
          if (!next) return
          e.preventDefault()
          const [column, row] = next
          if (column! < 0 || column! > 7 || row! < 0 || row! > 7) return
          const file = FILES[flipped ? 7 - column! : column!]
          const rank = flipped ? row! + 1 : 8 - row!
          node.querySelector<HTMLButtonElement>(`[data-square="${file}${rank}"]`)?.focus()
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

/** Grid position (0..7, top-left origin) of a square as drawn. */
const pos = (square: string, flipped: boolean) => {
  const file = FILES.indexOf(square[0]!)
  const rank = Number(square[1])
  return flipped ? { x: 7 - file, y: rank - 1 } : { x: file, y: 8 - rank }
}

// Arrow colours after Chess.com's Game Review: green = better move, red = problem, orange = threat/idea.
const TONE_COLOR: Record<Tone, string> = { good: "var(--good)", bad: "var(--bad)", threat: "var(--threat)" }

export type Badge = "best" | "good" | "inaccuracy" | "mistake" | "blunder"
const BADGE: Record<Badge, { glyph: string; color: string; textColor: string; label: string }> = {
  best: { glyph: "star", color: "var(--good)", textColor: "#ffffff", label: "Best move" },
  good: { glyph: "check", color: "#77915A", textColor: "#ffffff", label: "Good move" },
  inaccuracy: { glyph: "?!", color: "#E5C553", textColor: "#1b180e", label: "Inaccuracy" },
  mistake: { glyph: "?", color: "var(--threat)", textColor: "#ffffff", label: "Mistake" },
  blunder: { glyph: "??", color: "var(--bad)", textColor: "#ffffff", label: "Blunder" }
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

// Arrow geometry in board square units (viewBox 0 0 8 8; 1 square = 1.0).
// Shaft ~12.5% of a square, bold Chess.com-proportioned head, unified polygon silhouette.
const SHAFT_HW = 0.0625
const HEAD_HW = 0.185
const HEAD_LEN = 0.30
const TAIL_OFFSET = 0.22
const TIP_OFFSET = 0.05

const fmt = (n: number) => Number(n.toFixed(4))

/** Build a single closed SVG path for either a straight arrow or a knight L-arrow. */
const buildArrow = (from: { x: number; y: number }, to: { x: number; y: number }) => {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const start0 = { x: from.x + 0.5, y: from.y + 0.5 }
  const end = { x: to.x + 0.5, y: to.y + 0.5 }
  const isKnight = (Math.abs(dx) === 1 && Math.abs(dy) === 2) || (Math.abs(dx) === 2 && Math.abs(dy) === 1)

  if (isKnight) {
    const corner = Math.abs(dy) === 2 ? { x: start0.x, y: end.y } : { x: end.x, y: start0.y }
    const u1 = { x: Math.sign(corner.x - start0.x), y: Math.sign(corner.y - start0.y) }
    const u2 = { x: Math.sign(end.x - corner.x), y: Math.sign(end.y - corner.y) }
    const n1 = { x: -u1.y, y: u1.x }
    const n2 = { x: -u2.y, y: u2.x }
    const tail = { x: start0.x + u1.x * TAIL_OFFSET, y: start0.y + u1.y * TAIL_OFFSET }
    const tip = { x: end.x - u2.x * TIP_OFFSET, y: end.y - u2.y * TIP_OFFSET }
    const base = { x: tip.x - u2.x * HEAD_LEN, y: tip.y - u2.y * HEAD_LEN }
    const cLeft = { x: corner.x + SHAFT_HW * (n1.x + n2.x), y: corner.y + SHAFT_HW * (n1.y + n2.y) }
    const cRight = { x: corner.x - SHAFT_HW * (n1.x + n2.x), y: corner.y - SHAFT_HW * (n1.y + n2.y) }

    const pts = [
      { x: tail.x + SHAFT_HW * n1.x, y: tail.y + SHAFT_HW * n1.y },
      cLeft,
      { x: base.x + SHAFT_HW * n2.x, y: base.y + SHAFT_HW * n2.y },
      { x: base.x + HEAD_HW * n2.x, y: base.y + HEAD_HW * n2.y },
      tip,
      { x: base.x - HEAD_HW * n2.x, y: base.y - HEAD_HW * n2.y },
      { x: base.x - SHAFT_HW * n2.x, y: base.y - SHAFT_HW * n2.y },
      cRight,
      { x: tail.x - SHAFT_HW * n1.x, y: tail.y - SHAFT_HW * n1.y }
    ]
    const d = `M${pts.map((p) => `${fmt(p.x)} ${fmt(p.y)}`).join("L")}Z`
    return { d, tailX: tail.x, tailY: tail.y }
  }

  const len = Math.hypot(dx, dy)
  if (len < 0.01) return null
  const ux = dx / len
  const uy = dy / len
  const nx = -uy
  const ny = ux
  const tail = { x: start0.x + ux * TAIL_OFFSET, y: start0.y + uy * TAIL_OFFSET }
  const tip = { x: end.x - ux * TIP_OFFSET, y: end.y - uy * TIP_OFFSET }
  const base = { x: tip.x - ux * HEAD_LEN, y: tip.y - uy * HEAD_LEN }

  const pts = [
    { x: tail.x + SHAFT_HW * nx, y: tail.y + SHAFT_HW * ny },
    { x: base.x + SHAFT_HW * nx, y: base.y + SHAFT_HW * ny },
    { x: base.x + HEAD_HW * nx, y: base.y + HEAD_HW * ny },
    tip,
    { x: base.x - HEAD_HW * nx, y: base.y - HEAD_HW * ny },
    { x: base.x - SHAFT_HW * nx, y: base.y - SHAFT_HW * ny },
    { x: tail.x - SHAFT_HW * nx, y: tail.y - SHAFT_HW * ny }
  ]
  const d = `M${pts.map((p) => `${fmt(p.x)} ${fmt(p.y)}`).join("L")}Z`
  return { d, tailX: tail.x, tailY: tail.y }
}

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

/**
 * A stateless board. With `input` it is playable by dragging or by tapping a piece and then a
 * square; `slide` animates the piece that just arrived; `arrows` draw over it.
 */
export const Board = <M>(h: Html.H<M>, o: {
  readonly fen: string
  readonly flipped: boolean
  readonly selected: string | null
  readonly targets: ReadonlyArray<string>
  readonly lastMove: { readonly from: string; readonly to: string } | null
  readonly arrows: ReadonlyArray<Arrow>
  readonly drag: { readonly from: string; readonly dx: number; readonly dy: number } | null
  /** Animate the last move's piece sliding in (off for a piece the user just dropped there) */
  readonly slide: boolean
  /** A move-quality badge on a square, as Game Review shows on the destination square */
  readonly badge: { readonly square: string; readonly kind: Badge } | null
  /** A square to point out with a subtle ring, such as the piece a hint says to move */
  readonly hint?: string | null
  /** Keep square focus while waiting for the server or showing a result. */
  readonly readOnly?: boolean
  readonly input: BoardInput<M> | null
}) => {
  const board = cells(o.fen)
  const squares = Array.from({ length: 64 }, (_, i) => {
    const x = i % 8
    const y = Math.floor(i / 8)
    const file = o.flipped ? 7 - x : x
    const rank = o.flipped ? y + 1 : 8 - y
    return { x, y, name: FILES[file]! + String(rank), piece: board[(8 - rank) * 8 + file] ?? null }
  })
  const slideFrom = o.lastMove ? pos(o.lastMove.from, o.flipped) : null
  const slideTo = o.lastMove ? pos(o.lastMove.to, o.flipped) : null
  const input = o.input
  const playable = input !== null && !o.readOnly
  const dragging = o.drag !== null
  const toMove = o.fen.split(" ")[1]
  const status = inspectPosition(o.fen)

  // Also animate the rook when the king castled on the last move.
  const castledRook = (() => {
    if (!o.slide || dragging || !o.lastMove) return null
    const toFile = FILES.indexOf(o.lastMove.to[0]!)
    const fromFile = FILES.indexOf(o.lastMove.from[0]!)
    const rank = o.lastMove.to[1]!
    if (o.lastMove.from[1] !== rank || Math.abs(toFile - fromFile) !== 2) return null
    const moved = board[(8 - Number(rank)) * 8 + toFile]
    if (!moved || moved.toLowerCase() !== "k") return null
    return toFile === 6
      ? { square: `f${rank}`, from: pos(`h${rank}`, o.flipped), to: pos(`f${rank}`, o.flipped) }
      : { square: `d${rank}`, from: pos(`a${rank}`, o.flipped), to: pos(`d${rank}`, o.flipped) }
  })()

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
      `board relative aspect-square w-full select-none overflow-hidden rounded-[8px] ` +
        `${playable ? "playable" : ""} ${dragging ? "is-dragging cursor-grabbing" : ""}`
    )
    .attr("data-flipped", o.flipped ? "true" : "false")
    .attr("role", input ? "group" : "img")
    .attr("aria-label", `Chessboard, ${o.flipped ? "Black" : "White"} at the bottom${input ? ". Use arrow keys to navigate, Enter or Space to select." : ""}`)
    .attr("data-playable", playable ? "true" : "false")
  const mounted = input ? root.onMount(TrackPointer().pipe(Mount.map(input.pointer))) : root

  return mounted.children(
    h.div.class("grid grid-cols-8 grid-rows-8 absolute inset-0").children(
      squares.map(({ x, y, name, piece }) => {
        const dark = (x + y) % 2 === 1
        const isLast = o.lastMove !== null && (o.lastMove.from === name || o.lastMove.to === name)
        const isSelected = o.selected === name
        const isTarget = o.targets.includes(name)
        const bg = dark ? "bg-[var(--sq-dark)]" : "bg-[var(--sq-light)]"
        const isKingSlide = o.slide && !dragging && o.lastMove !== null && o.lastMove.to === name && slideFrom && slideTo
        const isRookSlide = castledRook !== null && castledRook.square === name
        const slide = Boolean(isKingSlide || isRookSlide)
        const dxSlide = isKingSlide && slideFrom && slideTo
          ? slideFrom.x - slideTo.x
          : isRookSlide && castledRook
          ? castledRook.from.x - castledRook.to.x
          : 0
        const dySlide = isKingSlide && slideFrom && slideTo
          ? slideFrom.y - slideTo.y
          : isRookSlide && castledRook
          ? castledRook.from.y - castledRook.to.y
          : 0
        const lifted = o.drag !== null && o.drag.from === name
        const label = piece ? `${name}, ${piece === piece.toUpperCase() ? "white" : "black"} ${PIECE_NAME[piece.toLowerCase()]}` : name
        const own = !!piece && (piece === piece.toUpperCase() ? "w" : "b") === toMove
        const isChecked = status.kind === "normal" && status.checkedKing === name
        const isMated = status.kind === "checkmate" && status.loserKing === name
        const isWinnerKing = status.kind === "checkmate" && status.winnerKing === name
        const isStalemateKing = status.kind === "stalemate" && (status.kingSquare === name || status.otherKingSquare === name)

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
          ? {
            key: `mate-loser-${o.fen}`,
            label: "Checkmated",
            color: "var(--bad)",
            textColor: "#ffffff",
            glyph: "#"
          }
          : isWinnerKing
          ? {
            key: `mate-winner-${o.fen}`,
            label: "Winner",
            color: "var(--good)",
            textColor: "#ffffff",
            glyph: "crown"
          }
          : isStalemateKing
          ? {
            key: `stalemate-${name}-${o.fen}`,
            label: "Stalemate",
            color: "#686E7A",
            textColor: "#ffffff",
            glyph: "½"
          }
          : null

        const tintStyle = isSelected
          ? `background:${dark ? "var(--sq-sel-dark)" : "var(--sq-sel-light)"};box-shadow:inset 0 0 0 2px rgba(255,248,200,0.42)`
          : isLast
          ? `background:${dark ? "var(--sq-last-dark)" : "var(--sq-last-light)"}`
          : ""

        const coordColor = dark ? "text-[var(--sq-coord-on-dark)]" : "text-[var(--sq-coord-on-light)]"

        const cell = input
          ? h.button
            .attr("type", "button")
            .attr("tabindex", x === 0 && y === 0 ? "0" : "-1")
            .attr("aria-label", `${label}${isTarget ? ", legal destination" : ""}${isLast ? ", last move" : ""}${isChecked ? ", in check" : ""}`)
            .attr("aria-pressed", isSelected ? "true" : undefined)
            .attr("aria-disabled", playable ? undefined : "true")
            // Pointer input goes through TrackPointer; this is for Enter and Space only.
            .on("click", (p) => (playable && !p.pointerType ? input.key(name) : undefined))
          : h.div.attr("aria-label", label)

        return cell
          .key(name)
          .attr("data-square", name)
          .attr("data-own", own ? "true" : "false")
          .class(
            `square relative ${bg} ${playable ? (own ? "cursor-grab" : isTarget ? "cursor-pointer" : "cursor-default") : ""} ` +
              (isTarget ? "is-target " : "") +
              (isTarget && dragging ? "target-hover" : "")
          )
          .children(
            tintStyle ? h.span.class("pointer-events-none absolute inset-0").attr("style", tintStyle) : null,
            isChecked
              ? h.span.key(`check-${name}-${o.fen}`).class("check-glow pointer-events-none absolute inset-0")
              : null,
            isMated
              ? h.span.key(`mated-${name}-${o.fen}`).class("mate-king-glow pointer-events-none absolute inset-0")
              : null,
            o.hint === name
              ? h.span.key(`hint-${name}`).class("board-hint pointer-events-none absolute inset-[3%] rounded-full")
              : null,
            x === 0
              ? h.span.class(`board-coord pointer-events-none absolute left-[6%] top-[4.5%] text-[clamp(9px,1.25vw,12px)] font-bold leading-none ${coordColor}`).children(name[1]!)
              : null,
            y === 7
              ? h.span.class(`board-coord pointer-events-none absolute bottom-[4%] right-[6%] text-[clamp(9px,1.25vw,12px)] font-bold leading-none ${coordColor}`).children(name[0]!)
              : null,
            isTarget
              ? piece
                ? h.svg
                  .attr("viewBox", "0 0 100 100")
                  .attr("aria-hidden", "true")
                  .class("target-ring pointer-events-none absolute inset-0 h-full w-full")
                  .children(
                    h.circle
                      .attr("cx", "50")
                      .attr("cy", "50")
                      .attr("r", "43.5")
                      .attr("fill", "none")
                      .attr("stroke", "rgba(0,0,0,0.22)")
                      .attr("stroke-width", "9")
                  )
                : h.span.class("target-dot pointer-events-none absolute left-1/2 top-1/2 h-[29%] w-[29%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/[0.21]")
              : null,
            piece
              ? h.img
                // Remount per position so the slide replays for each new move.
                .key(`${piece}-${o.fen}`)
                .attr("src", pieceSrc(piece))
                .attr("alt", "")
                .attr("draggable", "false")
                .class(
                  "board-piece pointer-events-none absolute inset-0 h-full w-full " +
                    (lifted ? "piece-lifted" : slide ? "piece-slide" : "")
                )
                .attr(
                  "style",
                  lifted
                    ? `transform:translate(${o.drag!.dx}px,${o.drag!.dy}px) scale(1.14)`
                    : slide
                    ? `--dx:${dxSlide};--dy:${dySlide}`
                    : ""
                )
              : null,
            squareBadge
              ? h.span
                .key(squareBadge.key)
                .attr("role", "img")
                .attr("aria-label", squareBadge.label)
                .class("board-badge badge-pop pointer-events-none absolute z-30 grid h-[36%] w-[36%] place-items-center rounded-full text-[clamp(9px,1.45vw,14px)] font-extrabold leading-none tracking-[-0.04em]")
                .attr("style", badgePosStyle(x, y, squareBadge.color, squareBadge.textColor))
                .children(BadgeIcon(h, squareBadge.glyph))
              : null
          )
      })
    ),
    arrows.length === 0
      ? null
      : h.svg
        .attr("viewBox", "0 0 8 8")
        .class("board-arrows pointer-events-none absolute inset-0 z-20 h-full w-full")
        .attr("aria-hidden", "true")
        .children(
          arrows.map((a, i) => {
            const geom = buildArrow(pos(a.from, o.flipped), pos(a.to, o.flipped))
            if (!geom) return null
            const color = TONE_COLOR[a.tone]
            return h.path
              .key(`${a.from}${a.to}${a.tone}${i}`)
              .class("board-arrow")
              .attr("d", geom.d)
              .attr("style", `fill:${color};transform-origin:${fmt(geom.tailX)}px ${fmt(geom.tailY)}px;animation-delay:${i * 55}ms`)
          })
        ),
    status.kind === "checkmate" || status.kind === "stalemate"
      ? h.div
        .key(`result-${status.kind}-${o.fen}`)
        .class("pointer-events-none absolute inset-0 z-[24]")
        .children(
          h.div.class("board-result-vignette absolute inset-0"),
          h.div
            .attr("role", "status")
            .class(
              `board-result-pill absolute flex items-center gap-2 sm:gap-2.5 whitespace-nowrap rounded-full px-2.5 py-1.5 sm:px-4 sm:py-2 ${resultPillClass}`
            )
            .children(
              h.span
                .class(
                  "grid h-6 w-6 shrink-0 place-items-center rounded-full text-[12px] font-extrabold text-white " +
                    (status.kind !== "checkmate" ? "bg-[#686E7A]" : status.winner === userColor ? "bg-[var(--good)]" : "bg-[var(--bad)]")
                )
                .children(status.kind === "checkmate" ? "#" : "½"),
              h.div.class("flex items-baseline gap-2 whitespace-nowrap").children(
                h.span.class("text-[13px] sm:text-[14px] font-semibold tracking-[-0.01em] text-[var(--text)]").children(
                  status.kind === "checkmate" ? "Checkmate" : "Stalemate"
                ),
                h.span.class("text-[11px] sm:text-[12px] font-medium text-[var(--muted)]").children(
                  status.kind !== "checkmate" ? "Draw" : status.winner === userColor ? "You win" : "You were mated"
                )
              ),
              h.span.class("num ml-0.5 whitespace-nowrap rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-[var(--text)]").children(
                status.kind === "checkmate" ? status.score : "½–½"
              )
            )
        )
      : null
  )
}
