/**
 * Pointer-drag geometry for the floating preview window.
 *
 * The window lives inside the conversation stage, so a drag has to stay inside
 * that box: a card dragged past the edge could never be grabbed again. All
 * values are pixels inside the stage, never viewport coordinates.
 */

export type Point = { readonly x: number; readonly y: number };
export type Size = { readonly width: number; readonly height: number };

/** Default inset from the stage's top-right corner. */
export const CUA_PREVIEW_INSET = 12;

/** Top-right dock position for a window of this size. */
export function dockTopRight(bounds: Size, size: Size, inset = CUA_PREVIEW_INSET): Point {
  return {
    x: Math.max(0, bounds.width - size.width - inset),
    y: inset,
  };
}

/**
 * Keep the whole card inside the box. When the card is wider than the box it
 * is pinned to the left so its own left edge stays reachable.
 */
export function clampToBounds(position: Point, size: Size, bounds: Size): Point {
  const maxX = Math.max(0, bounds.width - size.width);
  const maxY = Math.max(0, bounds.height - size.height);
  return {
    x: Math.min(Math.max(0, position.x), maxX),
    y: Math.min(Math.max(0, position.y), maxY),
  };
}

/**
 * One drag step. `origin` is where the card was when the drag began and
 * `delta` is the pointer movement since then; the result is clamped so a fast
 * flick can never throw the card out of reach.
 */
export function dragTo(
  origin: Point,
  delta: Point,
  size: Size,
  bounds: Size,
): Point {
  return clampToBounds(
    { x: origin.x + delta.x, y: origin.y + delta.y },
    size,
    bounds,
  );
}
