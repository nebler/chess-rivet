/** Keep the mouse grab point. Center a touch lift above the finger, even from a corner press. */
export function boardGrip(e: PointerEvent, box: DOMRect, file: number, rank: number) {
  const touch = e.pointerType === "touch";
  return {
    x: e.clientX, y: e.clientY, touch,
    originX: touch ? box.left + (file + .5) * box.width / 8 : e.clientX,
    originY: touch ? box.top + (rank + .5) * box.height / 8 : e.clientY,
  };
}

export type BoardGrip = ReturnType<typeof boardGrip>;

export function dragging(grip: BoardGrip, e: PointerEvent) {
  return Math.hypot(e.clientX - grip.x, e.clientY - grip.y) >= (grip.touch ? 8 : 4);
}

/** Reduce the lift near the top edge so the sprite clears the clock and the target stays visible. */
export function gripOffsetY(grip: BoardGrip, clientY: number, box: DOMRect, piece: HTMLImageElement) {
  if (!grip.touch) return clientY - grip.originY;
  const cell = box.height / 8;
  const y = clientY - box.top;
  const scale = Math.min(1.08, Math.max(.60, .60 + .54 * (y / cell - .5)));
  piece.style.setProperty("--lift-scale", String(scale));
  const centerY = Math.max(y - .82 * cell, .5 * scale * cell - 10);
  return box.top + centerY - grip.originY;
}
