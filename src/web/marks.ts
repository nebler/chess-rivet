const FILES = "abcdefgh"
/** Grid position (0..7, top-left origin) of a square as drawn. */
export const pos = (square: string, flipped: boolean) => {
  const file = FILES.indexOf(square[0]!)
  const rank = Number(square[1])
  return flipped ? { x: 7 - file, y: rank - 1 } : { x: file, y: 8 - rank }
}

// Arrow geometry in board square units (viewBox 0 0 8 8; 1 square = 1.0).
// Shaft ~12.5% of a square, bold Chess.com-proportioned head, unified polygon silhouette.
const SHAFT_HW = 0.0625
const HEAD_HW = 0.185
const HEAD_LEN = 0.30
const TAIL_OFFSET = 0.34
const TIP_OFFSET = 0.05

const fmt = (n: number) => Number(n.toFixed(4))

/** Build a single closed SVG path for either a straight arrow or a knight L-arrow. */
export const buildArrow = (from: { x: number; y: number }, to: { x: number; y: number }, straight = false, tipOffset = TIP_OFFSET, tailOffset = TAIL_OFFSET) => {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const start0 = { x: from.x + 0.5, y: from.y + 0.5 }
  const end = { x: to.x + 0.5, y: to.y + 0.5 }
  const isKnight = (Math.abs(dx) === 1 && Math.abs(dy) === 2) || (Math.abs(dx) === 2 && Math.abs(dy) === 1)

  if (isKnight && !straight) {
    const corner = Math.abs(dy) === 2 ? { x: start0.x, y: end.y } : { x: end.x, y: start0.y }
    const u1 = { x: Math.sign(corner.x - start0.x), y: Math.sign(corner.y - start0.y) }
    const u2 = { x: Math.sign(end.x - corner.x), y: Math.sign(end.y - corner.y) }
    const n1 = { x: -u1.y, y: u1.x }
    const n2 = { x: -u2.y, y: u2.x }
    const tail = { x: start0.x + u1.x * tailOffset, y: start0.y + u1.y * tailOffset }
    const tip = { x: end.x - u2.x * tipOffset, y: end.y - u2.y * tipOffset }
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
    // The centreline the draw-in mask strokes along, tail to tip.
    const spine = `M${fmt(tail.x)} ${fmt(tail.y)}L${fmt(corner.x)} ${fmt(corner.y)}L${fmt(tip.x)} ${fmt(tip.y)}`
    return { d, spine }
  }

  const len = Math.hypot(dx, dy)
  if (len < 0.01) return null
  const ux = dx / len
  const uy = dy / len
  const nx = -uy
  const ny = ux
  const tail = { x: start0.x + ux * tailOffset, y: start0.y + uy * tailOffset }
  const tip = { x: end.x - ux * tipOffset, y: end.y - uy * tipOffset }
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
  const spine = `M${fmt(tail.x)} ${fmt(tail.y)}L${fmt(tip.x)} ${fmt(tip.y)}`
  return { d, spine }
}

/** Shared board annotations. Pointer capture keeps a stroke on its starting board. */
export function attachMarks(node: SVGSVGElement, flipped: boolean) {
  const marks = new Map<string, { from: string; to: string }>()
  let press: { id: number; from: string; to: string } | null = null
  let anchor: string | null = null
  const board = () => node.parentElement
  const squareAt = (x: number, y: number) => {
    const el = board()
    if (!el) return null
    const r = el.getBoundingClientRect()
    const col = Math.floor(((x - r.left) / r.width) * 8)
    const row = Math.floor(((y - r.top) / r.height) * 8)
    if (col < 0 || col > 7 || row < 0 || row > 7) return null
    return FILES[flipped ? 7 - col : col]! + String(flipped ? row + 1 : 8 - row)
  }
  const shape = (m: { from: string; to: string }, live = false) => {
    const cls = `bd-user${live ? " is-live" : ""}`
    if (m.from === m.to) {
      const { x, y } = pos(m.from, flipped)
      return `<circle class="${cls} bd-user-ring" cx="${x + 0.5}" cy="${y + 0.5}" r="0.45"/>`
    }
    const geom = buildArrow(pos(m.from, flipped), pos(m.to, flipped))
    return geom ? `<path class="${cls} bd-user-arrow" d="${geom.d}"/>` : ""
  }
  const draw = () => {
    const preview = press ?? (anchor ? { from: anchor, to: anchor } : null)
    const live = preview && !marks.has(`${preview.from}${preview.to}`) ? shape(preview, true) : ""
    node.innerHTML = [...marks.values()].map((m) => shape(m)).join("") + live
  }
  const toggle = (from: string, to: string) => {
    const key = from + to
    if (marks.has(key)) marks.delete(key)
    else marks.set(key, { from, to })
  }
  const cancelAnchor = () => {
    if (!anchor) return
    anchor = null
    draw()
  }
  // Native keyboard / assistive activation of a square must never submit a move in Draw.
  const activate = (e: MouseEvent) => {
    if (e.detail !== 0 || !document.documentElement.hasAttribute("data-drawing")) return
    const square = (e.target as Element).closest<HTMLElement>("button[data-square]")?.dataset.square
    if (!square) return
    e.stopImmediatePropagation()
    e.preventDefault()
    if (press) return
    if (anchor) {
      toggle(anchor, square)
      anchor = null
    } else anchor = square
    draw()
  }
  const down = (e: PointerEvent) => {
    if (press || (e.target as Element).closest(".an-promote")) return
    cancelAnchor()
    const drawMode = document.documentElement.hasAttribute("data-drawing")
    if (e.button === 0 && !drawMode && !e.shiftKey && !e.ctrlKey) {
      if (marks.size) { marks.clear(); draw() }
      return
    }
    if (e.button !== 0 && e.button !== 2) return
    e.stopImmediatePropagation()
    const square = squareAt(e.clientX, e.clientY)
    if (!square) return
    press = { id: e.pointerId, from: square, to: square }
    board()?.setPointerCapture(e.pointerId)
    e.preventDefault()
    draw()
  }
  const move = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return
    const square = squareAt(e.clientX, e.clientY) ?? press.to
    if (square === press.to) return
    press.to = square
    draw()
  }
  const up = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return
    const to = squareAt(e.clientX, e.clientY)
    if (to) toggle(press.from, to)
    press = null
    draw()
  }
  const cancel = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return
    press = null
    draw()
  }
  const menu = (e: Event) => e.preventDefault()
  const el = node.parentElement!
  const clear = () => {
    const id = press?.id
    marks.clear()
    press = null
    anchor = null
    if (id !== undefined && el.hasPointerCapture(id)) el.releasePointerCapture(id)
    draw()
  }
  el.addEventListener("click", activate, true)
  el.addEventListener("end-drawing", cancelAnchor)
  el.addEventListener("pointerdown", down, true)
  el.addEventListener("pointermove", move)
  el.addEventListener("pointerup", up)
  el.addEventListener("pointercancel", cancel)
  el.addEventListener("lostpointercapture", cancel)
  el.addEventListener("contextmenu", menu)
  el.addEventListener("clear-marks", clear)
  return {
    clear,
    dispose() {
      el.removeEventListener("click", activate, true)
      el.removeEventListener("end-drawing", cancelAnchor)
      el.removeEventListener("pointerdown", down, true)
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerup", up)
      el.removeEventListener("pointercancel", cancel)
      el.removeEventListener("lostpointercapture", cancel)
      el.removeEventListener("contextmenu", menu)
      el.removeEventListener("clear-marks", clear)
    },
  }
}
